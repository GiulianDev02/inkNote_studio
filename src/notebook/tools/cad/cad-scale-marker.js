import { emit } from '../../../shared/core/events.js';
import { cadScaleBar, formatCadScaleRatio } from './cad-scale.js';

export function updateCadMarker(page, denominator, zoom, inkDark = false) {
  if (!page.wrapper?.appendChild) return;
  let button = page.cadMarker;
  if (!denominator) {
    if (!button) return;
    button.remove();
    page.cadMarker = null;
    return;
  }
  const darkPaper = Boolean(inkDark);
  if (button && button.zoom === zoom && button.denominator === denominator && button.darkPaper === darkPaper) return;
  if (!button) {
    button = document.createElement('button');
    button.className = 'cad-scale-marker';
    button.type = 'button';
    button.title = 'Cambia scala pagina';
    button.onclick = e => { e.stopPropagation(); emit('cad:open-scale', page); };
    page.wrapper.appendChild(button);
    page.cadMarker = button;
  }
  button.zoom = zoom;
  button.denominator = denominator;
  button.darkPaper = darkPaper;
  button.dataset.paperDark = darkPaper ? 'true' : 'false';

  const ratio = formatCadScaleRatio(denominator);
  const { labels, width } = cadScaleBar(denominator, zoom);
  const roundedWidth = Math.max(24, Math.round(width));
  button.style.transform = `scale(${1 / zoom}) translate(-12px, -12px)`;
  button.setAttribute('aria-label', `Scala pagina ${ratio}, tocca per modificare`);
  button.dataset.compact = roundedWidth < 68 ? 'true' : 'false';

  const head = document.createElement('div');
  head.className = 'cad-scale-marker-ratio';
  head.textContent = ratio;

  const ticks = document.createElement('div');
  ticks.className = 'cad-scale-marker-ticks';
  ticks.style.width = `${roundedWidth}px`;
  for (const label of labels) {
    const tick = document.createElement('span');
    tick.textContent = label;
    ticks.appendChild(tick);
  }

  const bar = document.createElement('i');
  bar.className = 'cad-scale-marker-bar';
  bar.style.width = `${roundedWidth}px`;
  bar.setAttribute('aria-hidden', 'true');

  button.replaceChildren(head, ticks, bar);
}
