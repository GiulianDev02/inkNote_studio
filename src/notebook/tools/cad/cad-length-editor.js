import { state } from '../../../shared/core/state.js';
import { appendCadPoint } from './cad-ink.js';
import { CAD_MAX_INPUT_STROKES } from './cad-dimensioning.js';
import { parseCadNumberInput } from './cad-scale.js';

const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

const pen = icon('M4 16 16 4q2-2 4 0t0 4L8 20l-5 1z M14 6l4 4 M4 16l4 4');
const keyboard = icon('M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2z M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8');
const back = icon('M21 5H9l-7 7 7 7h12z M12 9l6 6m0-6-6 6');

export function validLength(text) {
  return /^\d+(?:[.,]\d+)?$/.test(text.trim()) && parseCadNumberInput(text) > 0;
}

// A fresh page stroke supersedes panel ink. Editing a suggestion supersedes
// pending worker replies, including a delayed reply for the same stroke count.
export function attachLengthEditor(ui, job, inputBox, apply, read) {
  const { fields, status, accept, bar, signal } = ui;
  bar.classList.add('cad-length');
  const title = bar.querySelector('strong');
  title.insertAdjacentHTML('afterbegin', icon('M3 5v14m18-14v14M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4'));
  accept.insertAdjacentHTML('afterbegin', icon('M4 12l5 5L20 6'));
  accept.hidden = false;
  accept.disabled = true;
  fields.innerHTML = `
    <label class="cad-reading"><input aria-label="Nuova lunghezza" type="text" inputmode="none"
      autocomplete="off" spellcheck="false" placeholder="Misura"><span></span></label>
    <button type="button" class="cad-pen" title="Riscrivi a mano" aria-label="Riscrivi a mano" aria-pressed="false">${pen}</button>
    <button type="button" class="cad-keys" title="Tastierino" aria-label="Tastierino" aria-pressed="false">${keyboard}</button>
    <div class="cad-choices" role="group" aria-label="Letture possibili"></div>
    <div class="cad-pad" hidden>
      <div class="cad-paper"><span>Scrivi qui, ad esempio 12,5</span>
        <canvas aria-label="Scrivi la nuova misura"></canvas></div>
      <div class="cad-pad-tools">
        <button type="button" aria-label="Annulla ultimo tratto" title="Annulla ultimo tratto">${icon('M9 4 3 10l6 6M3 10h11q7 0 7 6t-7 5')}</button>
        <button type="button" aria-label="Pulisci riquadro" title="Pulisci riquadro">${icon('M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7')}</button>
      </div>
    </div>
    <div class="cad-keypad" hidden></div>`;
  fields.querySelector('.cad-reading span').textContent = job.unit;
  const input = fields.querySelector('input');
  const choices = fields.querySelector('.cad-choices');
  const penButton = fields.querySelector('.cad-pen');
  const keysButton = fields.querySelector('.cad-keys');
  const keypad = fields.querySelector('.cad-keypad');
  const pad = fields.querySelector('.cad-pad');
  const canvas = pad.querySelector('canvas');
  const paper = pad.querySelector('.cad-paper');
  const [undo, clear] = pad.querySelectorAll('button');
  let revision = 0, timer, pointer = null, paths = [];
  let mode = '';
  const place = ui.highlight(job.pageData, job.line, inputBox);

  function invalidate(keepChoices = false) {
    clearTimeout(timer);
    clearTimeout(job.timer);
    if (!keepChoices) choices.replaceChildren();
    else for (const button of choices.children) button.disabled = true;
    return ++revision;
  }
  function display(text, message) {
    input.value = text;
    status.textContent = message;
    accept.disabled = !validLength(text);
  }
  function edit() {
    invalidate();
    if (input.value.includes('.')) {
      const cursor = input.selectionStart;
      input.value = input.value.replace('.', ',');
      input.setSelectionRange(cursor, cursor);
    }
    accept.disabled = !validLength(input.value);
    status.textContent = accept.disabled ? 'Completa la misura' : 'Modifica manuale';
  }
  function suggest(result, token) {
    if (signal.aborted || revision !== token) return;
    if (result?.alternatives?.length) {
      display('', 'Scegli una lettura');
      for (const text of result.alternatives) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = text;
        btn.onclick = () => { invalidate(); display(text, 'Misura scelta'); };
        choices.appendChild(btn);
      }
    } else if (result?.partial) display(result.partial, 'Aggiungi i decimali');
    else if (result?.text) display(result.text, 'Verifica misura');
    else display('', 'Riscrivi o digita');
  }
  function setMode(next) {
    if (mode === next) return;
    mode = next;
    keypad.hidden = mode !== 'keys';
    pad.hidden = mode !== 'pen';
    keysButton.setAttribute('aria-pressed', String(!keypad.hidden));
    penButton.setAttribute('aria-pressed', String(!pad.hidden));
    // Position before the next pen contact, including rapid taps on tablets.
    place();
    if (mode === 'keys') {
      input.focus({ preventScroll: true });
      if (input.value.endsWith(',')) input.setSelectionRange(input.value.length, input.value.length);
      else input.select();
    } else input.blur();
    if (mode === 'pen') paint();
  }
  function writing() {
    paths = [];
    pointer = null;
    setMode('');
    display('', 'Scrivi sul foglio…');
    return invalidate();
  }
  input.oninput = edit;
  input.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!accept.disabled) bar.requestSubmit();
    }
  };
  input.onclick = () => { if (mode !== 'keys') setMode('keys'); };
  penButton.onclick = () => setMode(mode === 'pen' ? '' : 'pen');
  keysButton.onclick = () => setMode(mode === 'keys' ? '' : 'keys');
  bar.onsubmit = e => {
    e.preventDefault();
    if (!accept.disabled && validLength(input.value)) apply(parseCadNumberInput(input.value));
  };

  for (const key of '12345⌫67890,') {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (key === '⌫') {
      btn.innerHTML = back;
      btn.setAttribute('aria-label', 'Cancella cifra');
    } else btn.textContent = key;
    btn.onpointerdown = e => e.preventDefault();
    btn.onclick = () => {
      let start = input.selectionStart;
      const end = input.selectionEnd;
      if (key === '⌫' && start === end) start = Math.max(0, start - 1);
      const rest = input.value.slice(0, start) + input.value.slice(end);
      if (key === ',' && /[.,]/.test(rest)) return;
      const value = key === '⌫' ? '' : key === ',' && !start ? '0,' : key;
      input.setRangeText(value, start, end, 'end');
      input.focus({ preventScroll: true });
      edit();
    };
    keypad.appendChild(btn);
  }

  // This canvas is independent of page history. It replaces the proposed
  // value only. Cancel never changes the original ink or the segment.
  function paint() {
    if (pad.hidden) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.strokeStyle = ctx.fillStyle = '#d9f3ff';
    ctx.lineWidth = 2.4;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const path of paths) {
      const first = path[0];
      ctx.beginPath();
      ctx.arc(first.x, first.y, 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const p of path) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    paper.classList.toggle('has-ink', paths.length > 0);
    clear.disabled = undo.disabled = !paths.length || pointer !== null;
  }
  function readPad() {
    const token = invalidate();
    paint();
    display('', paths.length ? 'Lettura…' : 'Scrivi nel riquadro');
    if (!paths.length) return;
    timer = setTimeout(async () => {
      const result = await read(paths.map(points => ({ points })));
      suggest(result, token);
    }, 420);
  }
  function move(e) {
    if (pointer !== e.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    const path = paths.at(-1);
    const ctx = canvas.getContext('2d');
    const events = e.getCoalescedEvents?.();
    ctx.beginPath();
    ctx.moveTo(path.at(-1).x, path.at(-1).y);
    for (const sample of events?.length ? events : [e]) {
      if (path.length >= 1024) {
        pointer = null;
        paths.pop();
        paint();
        display('', 'Tratto troppo lungo');
        return;
      }
      if (appendCadPoint(path, sample.clientX - rect.left, sample.clientY - rect.top)) {
        ctx.lineTo(path.at(-1).x, path.at(-1).y);
      }
    }
    ctx.stroke();
  }
  canvas.onpointerdown = e => {
    if (e.button !== 0 || pointer !== null || (e.pointerType === 'touch' && state.palmRejection)) return;
    if (paths.length >= CAD_MAX_INPUT_STROKES) {
      invalidate();
      accept.disabled = true;
      status.textContent = 'Pulisci il riquadro';
      return;
    }
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    invalidate(true);
    const rect = canvas.getBoundingClientRect();
    paths.push([{x: e.clientX - rect.left, y: e.clientY - rect.top}]);
    display('', 'Scrivi nel riquadro');
    paint();
  };
  canvas.onpointermove = move;
  canvas.onpointerup = e => {
    if (pointer !== e.pointerId) return;
    move(e);
    if (pointer === null) return;
    pointer = null;
    readPad();
  };
  canvas.onlostpointercapture = canvas.onpointercancel = e => {
    if (pointer !== e.pointerId) return;
    pointer = null;
    paths.pop();
    readPad();
  };
  undo.onclick = () => { paths.pop(); readPad(); };
  clear.onclick = () => { paths = []; readPad(); };
  const resize = new ResizeObserver(() => {
    if (!pad.hidden) paint();
  });
  resize.observe(paper);
  signal.addEventListener('abort', () => {
    resize.disconnect();
    clearTimeout(timer);
    pointer = null;
    paths = [];
  }, { once: true });
  return { writing, suggest, dispose: ui.dispose };
}
