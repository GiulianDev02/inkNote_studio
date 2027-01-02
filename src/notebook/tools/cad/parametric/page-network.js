import { diagonalWritingScene, networkReadings } from './network.js';
import { getPoint } from './model.js';

// Modello in mm, selezione e scrittura in pixel di pagina. La sigla identifica
// la singola lettura anche se più diagonali hanno gli stessi estremi.
export function pageDiagonalScene(doc, pair, space) {
  if (!pair) return { lines: [], layouts: [] };
  const scene = diagonalWritingScene(doc, pair);
  scene.lines[0].points = scene.lines[0].points.map(space.modelToPage);
  return scene;
}

export function networkLayout(doc, space, verify = false) {
  const hidden = new Set(doc.layers.filter(l => !l.visible).map(l => l.id));
  const visible = new Set([...doc.segments, ...doc.arcs].filter(e => !hidden.has(e.layerId))
    .flatMap(e => [e.p1, e.p2]));
  const rows = [];
  for (const row of networkReadings(doc)) {
    if (!verify && row.type !== 'diagonal') continue;
    const points = [getPoint(doc, row.p1), getPoint(doc, row.p2)];
    // Lo spigolo teorico di un raccordo può conservare una diagonale.
    if (points.some(p => !visible.has(p.id) && !p.virtual)) continue;
    const [a, b] = points.map(space.modelToPage);
    const x = (a.x + b.x) / 2;
    let y = (a.y + b.y) / 2;
    while (rows.some(other => Math.abs(x - other.x) < 44 && Math.abs(y - other.y) < 23)) y += 24;
    rows.push({ ...row, a, b, x, y });
  }
  return rows;
}

export function diagonalAt(rows, point, radius) {
  let nearest = null, best = Infinity;
  for (const row of rows) {
    const dx = Math.abs(row.x - point.x), dy = Math.abs(row.y - point.y);
    const distance = Math.hypot(dx, dy);
    if (row.type === 'diagonal' && dx <= Math.max(19, radius) && dy <= Math.max(11, radius) && distance < best) {
      nearest = row;
      best = distance;
    }
  }
  return nearest;
}
