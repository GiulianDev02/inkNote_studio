import { clampBoxToViewportRect, getVisualViewportRect } from '../../../../shared/ui-components/floating-menu-position.js';

const positionKey = 'inknote.cad.tuning.position';
const margin = 8;

export function tuningMarkup(controls) {
  return `
    <aside class="cp-survey cp-floating" data-role="floatPanel" aria-label="Regola" hidden>
      <div class="cp-float-head">
        <div class="cp-grip" data-role="grip" tabindex="0" role="group"
          aria-label="Sposta Regola trascinando o con le frecce" title="Trascina per spostare">
          <svg width="20" height="22" viewBox="0 0 20 22" fill="currentColor" aria-hidden="true">
            <circle cx="7" cy="5" r="1.7"/><circle cx="13" cy="5" r="1.7"/>
            <circle cx="7" cy="11" r="1.7"/><circle cx="13" cy="11" r="1.7"/>
            <circle cx="7" cy="17" r="1.7"/><circle cx="13" cy="17" r="1.7"/>
          </svg>
          Regola
        </div>
        <button type="button" data-role="foldTune" aria-label="Riduci Regola">−</button>
        <button type="button" data-role="closeTune" aria-label="Chiudi Regola">×</button>
      </div>
      <div class="cp-float-body" data-role="floatBody">${controls}</div>
    </aside>`;
}

export function createTuningPanel(root, q, header = root.querySelector('.cp-hud-top')) {
  const panel = q('floatPanel'), body = q('floatBody'), grip = q('grip'), fold = q('foldTune');
  let active = null, drag = null, preferred = null;
  try {
    const saved = JSON.parse(localStorage.getItem(positionKey));
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) preferred = saved;
  } catch { /* La posizione rimane disponibile nella sessione. */ }

  function place(pos) {
    const view = getVisualViewportRect();
    const bottom = Math.min(view.bottom, active.dock.getBoundingClientRect().top);
    const top = Math.max(view.top, header.getBoundingClientRect().bottom);
    const viewportRect = { ...view, top, height: bottom - top };
    panel.style.maxHeight = Math.max(50, viewportRect.height - 2 * margin) + 'px';
    panel.style.maxWidth = (view.width - 2 * margin) + 'px';
    const width = panel.offsetWidth, height = panel.offsetHeight;
    const { x, y } = clampBoxToViewportRect({
      x: pos?.x ?? view.right - width - margin, y: pos?.y ?? top + margin,
      width, height, viewportRect, margin
    });
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
    return { x, y };
  }

  function layout() {
    if (active) place(preferred);
  }
  const observer = new ResizeObserver(layout);

  function close() {
    if (!active) return;
    observer.disconnect();
    window.visualViewport?.removeEventListener('resize', layout);
    window.visualViewport?.removeEventListener('scroll', layout);
    active.button.setAttribute('aria-expanded', 'false');
    active.controls.hidden = panel.hidden = true;
    active = drag = null;
  }

  function collapse(value) {
    body.hidden = value;
    fold.textContent = value ? '+' : '−';
    fold.setAttribute('aria-label', value ? 'Espandi Regola' : 'Riduci Regola');
    fold.setAttribute('aria-expanded', String(!value));
    layout();
  }

  function bind(button, controls, dock) {
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      if (active?.button === button) return close();
      close();
      active = { button, controls, dock };
      button.setAttribute('aria-expanded', 'true');
      controls.hidden = panel.hidden = false;
      collapse(false);
      for (const el of [header, dock, root, panel]) observer.observe(el);
      window.visualViewport?.addEventListener('resize', layout);
      window.visualViewport?.addEventListener('scroll', layout);
    };
  }
  bind(q('tune'), q('tuning'), q('survey'));
  if (q('refineTune')) bind(q('refineTune'), q('refineSettings'), q('refine'));
  fold.onclick = () => collapse(!body.hidden);
  q('closeTune').onclick = close;

  function save() {
    try { localStorage.setItem(positionKey, JSON.stringify(preferred)); } catch { /* Storage non disponibile. */ }
  }

  // Solo la maniglia cattura il puntatore: cursori, scorrimento e foglio restano indipendenti.
  grip.onpointerdown = e => {
    if (drag || e.button !== 0) return;
    const rect = panel.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    preferred = place({ x: e.clientX - drag.dx, y: e.clientY - drag.dy });
  };
  grip.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    save();
  };
  grip.onkeydown = e => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!delta) return;
    e.preventDefault();
    const { left, top } = panel.getBoundingClientRect();
    preferred = place({ x: left + delta[0] * 12, y: top + delta[1] * 12 });
    save();
  };
  return { close, get open() { return !!active; } };
}
