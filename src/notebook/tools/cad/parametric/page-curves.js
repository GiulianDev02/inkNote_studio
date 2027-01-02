import { getSegment } from './model.js';
import { computeCornerFillet } from './fillet.js';
import { signedHeight, wallGeometry } from './wall-arc.js';
import { wallWritingScene } from './measurements.js';

export const arcMetrics = { chord: 'Corda', sagitta: 'Freccia', radius: 'Raggio' };

export function curveMeasurements(doc, arc) {
  const g = wallGeometry(doc, arc);
  const locks = doc.constraints.filter(c => c.arc === arc.id && Object.hasOwn(arcMetrics, c.type));
  return (arc.isFillet ? ['radius'] : Object.keys(arcMetrics)).map(type => {
    const constraint = locks.find(c => c.type === type);
    return { type, constraint, value: constraint?.value ?? g[type], derived: !constraint && locks.length >= 2 };
  });
}

// Il riconoscitore lavora sul foglio, non in mm. La riga virtuale
// è parallela alla corda e passa per il punto medio dell'arco.
export function curveWritingScene(doc, curves, metric, space) {
  const lines = [];
  for (const { arc } of curves) {
    if (arc.isFillet && metric !== 'radius') continue;
    const [line] = wallWritingScene(doc, arc, metric).lines;
    lines.push({ ...line, points: line.points.map(space.modelToPage) });
  }
  return { lines, layouts: [] };
}

export function filletTarget(doc, hit, first, initialRadius) {
  if (hit.arc?.isFillet) return { arc: hit.arc };
  let a = getSegment(doc, first), b = hit.line?.seg;
  if (!first && hit.vertex) {
    const edges = [...doc.segments, ...doc.arcs].filter(e => [e.p1, e.p2].includes(hit.vertex.id));
    if (edges.length !== 2 || edges.some(e => e.cx)) return null;
    [a, b] = edges;
  } else if (!first) return b ? { selected: b.id } : null;
  if (!a || !b || !doc.layers.some(l => l.visible && l.id === a.layerId)) return null;
  const fillet = computeCornerFillet(doc, a.id, b.id, initialRadius);
  if (!fillet) return null;
  // Evitare di staccare una diramazione o un altro arco dal nodo.
  if ([...doc.segments, ...doc.arcs].some(e => e.id !== a.id && e.id !== b.id &&
      [e.p1, e.p2].includes(fillet.cornerId))) return null;
  return { fillet };
}

// Si mantiene lo scarto iniziale tra punta e maniglia. La componente
// parallela alla corda non deve cambiare la freccia.
export function bendTarget(doc, arc, view, client, pixels) {
  if (!arc || arc.isFillet) return null;
  const g = wallGeometry(doc, arc);
  const handle = view.modelToScreen(g.handle);
  if (Math.hypot(client.x - handle.x, client.y - handle.y) > pixels) return null;
  const locked = doc.constraints.some(c => c.arc === arc.id && ['radius', 'sagitta', 'tangent'].includes(c.type));
  const offset = g.height - signedHeight(g.a, g.b, view.screenToModel(client));
  return {
    locked,
    command(pos) {
      const height = signedHeight(g.a, g.b, view.screenToModel(pos)) + offset;
      if (locked || Math.abs(height) < view.screenRadiusToPage(1) * view.mmPerPagePx) return null;
      return { type: 'bend', id: arc.id, height };
    }
  };
}
