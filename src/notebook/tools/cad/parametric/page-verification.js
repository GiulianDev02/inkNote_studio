import { state } from '../../../../shared/core/state.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { cadPageSpace } from '../cad-coordinates.js';
import { normalizeCadUnit } from '../cad-scale.js';
import { createNetworkPanel, networkMarkup } from './network-panel.js';
import { prepareCadCommand } from './commands.js';
import { getPoint } from './model.js';
import { networkLayout } from './page-network.js';
import { renderPageWalls } from './page-wall-layer.js';
import { svgEl } from './page-survey.js';

export function renderNetwork(page, doc, { verify = false, first, pair, selected, flexible } = {}) {
  renderPageWalls(page, doc);
  if (!doc) return;
  const space = cadPageSpace(state, page);
  const layer = page.wallLayer;
  const mark = (p, color) => svgEl('circle', { cx: p.x, cy: p.y, r: 7,
    stroke: color, 'stroke-width': 2, fill: 'none' }, layer);
  function line(a, b, color, active, dashed) {
    svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: color, 'stroke-width': active ? 3 : 1.5, 'stroke-dasharray': dashed ? '7 5' : 'none' }, layer);
  }
  if (flexible?.size) {
    const centers = new Set(doc.arcs.map(a => a.cx));
    for (const p of doc.points) {
      if (flexible.has(p.id) && !p.virtual && !centers.has(p.id)) mark(space.modelToPage(p), '#d97706');
    }
  }
  const rows = networkLayout(doc, space, verify);
  for (const row of rows) {
    if (row.type === 'diagonal') line(row.a, row.b, row.weight === -1 ? '#059669' : '#6366f1', false, true);
  }
  const active = rows.find(row => row.id === selected);
  if (active) line(active.a, active.b, '#9333ea', true, active.type === 'diagonal');
  for (const row of rows) {
    const color = row === active ? '#7e22ce' : row.type !== 'diagonal' ? '#155e75' :
      row.weight === -1 ? '#047857' : '#4f46e5';
    svgEl('rect', { x: row.x - 20, y: row.y - 10, width: 40, height: 20, rx: 6,
      stroke: color, fill: row === active ? color : 'white' }, layer);
    const label = svgEl('text', { x: row.x, y: row.y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, layer);
    label.style.stroke = 'none';
    label.style.fill = row === active ? 'white' : color;
    label.textContent = row.name + (row.pending ? '…' : '');
  }
  if (pair || first) {
    const a = space.modelToPage(getPoint(doc, pair?.p1 ?? first));
    mark(a, '#9333ea');
    if (pair) {
      const b = space.modelToPage(getPoint(doc, pair.p2));
      mark(b, '#9333ea');
      line(a, b, '#9333ea', true, true);
    }
  }
}

export function createPageVerification(publish, setMode) {
  const root = document.createElement('div');
  root.className = 'inkcad-survey inkcad-check';
  root.innerHTML = networkMarkup;
  const viewport = document.getElementById('viewport');
  viewport.after(root);
  const q = key => root.querySelector('[data-role="' + key + '"]');
  const fold = document.createElement('button');
  fold.type = 'button';
  q('swapPanel').before(fold);
  function collapse(value) {
    q('network').classList.toggle('is-folded', value);
    fold.textContent = value ? 'Espandi' : 'Riduci';
    fold.setAttribute('aria-expanded', String(!value));
  }
  fold.onclick = () => collapse(fold.getAttribute('aria-expanded') === 'true');
  let page, base;
  const observer = new ResizeObserver(() => {
    const rect = viewport.getBoundingClientRect();
    root.style.top = rect.top + 'px';
    root.style.height = rect.height + 'px';
  });
  const panel = createNetworkPanel({
    q, getSketch: () => base, unit: () => normalizeCadUnit(state.cadUnit), scale: () => 1,
    render, exit: () => setMode('move'),
    apply(draft) {
      if (!page || page.inkCad !== base || !publish(page, base, prepareCadCommand(base, { type: 'applyPreview', draft }))) {
        showToast('Compensazione non applicata. Controlla la pagina e le quote.', 'warning');
        return;
      }
      open(page);
      showToast('Compensazione applicata · Letture originali conservate', 'info');
    }
  });

  function render() {
    q('network').querySelector('strong').textContent = panel.preview ? 'Anteprima' : 'Verifica rilievo';
    if (page && page.inkCad === base) renderNetwork(page, panel.preview ?? base, {
      verify: true, selected: panel.selected, flexible: panel.flexible
    });
  }

  function open(target) {
    close();
    if (!target?.inkCad) {
      showToast('Prima ricostruisci uno schizzo o disegna una parete.', 'info');
      return setMode('move');
    }
    page = target;
    base = page.inkCad;
    collapse(false);
    observer.observe(viewport);
    panel.activate(true);
    render();
  }

  function close() {
    observer.disconnect();
    panel.activate(false);
    if (page) renderPageWalls(page);
    page = base = null;
  }

  return { open, close, get page() { return page; }, dispose() { close(); root.remove(); } };
}
