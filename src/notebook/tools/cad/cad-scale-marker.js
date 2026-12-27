import { emit } from '../../../shared/core/events.js';
import { cadScaleBar, formatCadScaleRatio } from './cad-scale.js';

export function updateCadMarker(page, denominator, zoom) {
  if (!page.wrapper?.appendChild) return;
  let button = page.cadMarker;
  if (!denominator) {
    if (!button) return;
    button.remove();
    page.cadMarker = null;
    return;
  }
  if (button && button.zoom === zoom && button.denominator === denominator) return;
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
  const { labels, width } = cadScaleBar(denominator, zoom);
  button.style.transform = 'scale(' + 1 / zoom + ') translate(-10px,-10px)';
  button.textContent = formatCadScaleRatio(denominator);
  const ticks = document.createElement('span');
  const bar = document.createElement('i');
  bar.style.width = width + 'px';
  ticks.style.width = width + 'px';
  for (const label of labels) {
    const tick = document.createElement('b');
    tick.textContent = label;
    ticks.appendChild(tick);
  }
  button.append(ticks, bar);
}
