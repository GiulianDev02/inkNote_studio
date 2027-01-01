import { ends, nearestEdge, nearestVertex, refinementTargets } from './refine.js';

export const commands = {
  join: ['Unisci', 'Tocca due vertici, oppure un vertice e la parete su cui agganciarlo'],
  separate: ['Separa', 'Tocca un nodo e poi il ramo da staccare'],
  corner: ['Spigolo', 'Tocca le due rette da tagliare o prolungare fino all’incrocio'],
  remove: ['Elimina vertice', 'Tocca il punto intermedio di due segmenti'],
  trim: ['Taglia', 'Tocca la parte di retta da togliere fino all’incrocio'],
  split: ['Spezza', 'Tocca una retta per aggiungere un vertice'],
  erase: ['Cancella', 'Tocca il segmento o l’arco da eliminare']
};

// La distanza di presa rimane costante sullo schermo: il modello è in mm.
export function refinementScale(view, radiusPx) {
  const mm = view.screenRadiusToPage(1) * view.mmPerPagePx;
  return {
    vertexRadius: radiusPx * mm, edgeRadius: radiusPx * mm, splitMargin: 2 * mm,
    snapRadius: radiusPx * mm, tolerance: mm, threshold: 3 * mm
  };
}

// La demo lavora in pixel; nel quaderno il chiamante converte le tolleranze
// dello schermo in millimetri. Il primo tocco non modifica mai il documento.
export function manualTap(s, mode, selected, pt, { vertexRadius = 18, edgeRadius = 16, splitMargin = 2 } = {}) {
  const targets = refinementTargets(s, selected, mode === 'corner');
  if (mode === 'remove' || mode === 'join' || (mode === 'separate' && !selected)) {
    const p = nearestVertex(targets, pt, selected, vertexRadius);
    if (mode === 'remove') return p ? { op: { type: mode, a: p.id } } : { hint: commands.remove[1] };
    if (!selected) {
      if (!p) return { hint: 'Tocca prima un vertice' };
      return { selected: p.id, hint: mode === 'join'
        ? 'Tocca il vertice di destinazione o una retta' : 'Tocca il ramo da staccare' };
    }
    if (p) return { op: { type: 'join', a: selected, b: p.id } };
  }
  const arcs = mode === 'separate' || mode === 'erase';
  const edge = nearestEdge(targets, pt, arcs, e => mode === 'join'
    ? !ends(e).includes(selected) : e.id !== selected, edgeRadius);
  if (!edge) return { hint: commands[mode][1] };
  if (mode === 'corner' && !selected) return { selected: edge.id, hint: 'Tocca la seconda retta' };
  if (mode === 'join') return { op: { type: 'tee', a: selected, b: edge.id } };
  if (selected) return { op: { type: mode, a: selected, b: edge.id } };
  return { op: { type: mode, a: edge.id, point: pt, splitMargin } };
}
