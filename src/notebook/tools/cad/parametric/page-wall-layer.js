import { state } from '../../../../shared/core/state.js';
import { cadPageSpace } from '../cad-coordinates.js';
import { angleGeometry, angleText } from './page-dimensions.js';
import { wallDistance, wallGeometry, wallPath } from './wall-arc.js';
import { formatCadLength, normalizeCadUnit, pointToSegmentDistance, UNIT_TO_MM } from '../cad-scale.js';

// Quote e prese sono elementi del foglio, non tratti né pixel della cache.
// La trasformazione del contenitore applica una sola volta pan e zoom.
export function wallScene(doc, space, unit) {
  const hidden = new Set(doc.layers.filter(l => !l.visible).map(l => l.id));
  const points = new Map(doc.points.map(p => [p.id, space.modelToPage(p)]));
  const measured = new Map(doc.constraints.filter(c => c.type === 'length').map(c => [c.seg, c]));
  const lines = [];
  for (const seg of doc.segments) {
    if (hidden.has(seg.layerId)) continue;
    const a = points.get(seg.p1), b = points.get(seg.p2);
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const side = dx < 0 || (dx === 0 && dy < 0) ? -1 : 1;
    const label = { x: (a.x + b.x) / 2 + side * dy * 16 / length,
      y: (a.y + b.y) / 2 - side * dx * 16 / length };
    const constraint = measured.get(seg.id);
    const mm = constraint?.value ?? length * space.mmPerPagePx;
    const text = formatCadLength(mm / UNIT_TO_MM[unit], unit);
    lines.push({ seg, a, b, label, constraint, mm, text });
  }
  return lines;
}

export function arcScene(doc, space) {
  const hidden = new Set(doc.layers.filter(l => !l.visible).map(l => l.id));
  const curves = [];
  for (const arc of doc.arcs) {
    if (hidden.has(arc.layerId)) continue;
    const g = wallGeometry(doc, arc);
    if (!g) continue;
    const a = space.modelToPage(g.a), b = space.modelToPage(g.b);
    curves.push({ arc, a, b, geometry: g, d: wallPath({ ...g, a, b, radius: g.radius / space.mmPerPagePx }) });
  }
  return curves;
}

export function wallHit(doc, view, client, radius, showLabels = true, preferred = null) {
  const lines = wallScene(doc, view, 'mm');
  let vertex = null, line = null, curve = null, nearest = radius, distance = radius;
  function endpoints(edge, a, b) {
    for (const [pos, id] of [[a, edge.p1], [b, edge.p2]]) {
      const d = Math.hypot(client.x - pos.x, client.y - pos.y);
      // Dopo Separa i due punti coincidono: spostare il ramo appena staccato.
      if (d < nearest || (d === nearest && (!vertex || vertex !== preferred))) {
        vertex = id;
        nearest = d;
      }
    }
  }
  for (const { arc, a, b, geometry } of arcScene(doc, view)) {
    endpoints(arc, view.pageToScreen(a), view.pageToScreen(b));
    const d = wallDistance(geometry, view.screenToModel(client)) / (view.screenRadiusToPage(1) * view.mmPerPagePx);
    if (d <= distance) { curve = arc; distance = d; }
  }
  for (const edge of lines) {
    const a = view.pageToScreen(edge.a), b = view.pageToScreen(edge.b);
    endpoints(edge.seg, a, b);
    const label = view.pageToScreen(edge.label);
    const d = Math.min(pointToSegmentDistance(client, a, b),
      showLabels ? Math.hypot(client.x - label.x, client.y - label.y) : Infinity);
    if (d <= distance) {
      line = edge;
      distance = d;
    }
  }
  return { vertex: vertex ? doc.points.find(p => p.id === vertex) : null, line, arc: line ? null : curve };
}

function svg(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

export function renderPageWalls(page, doc = page.inkCad, draft = null, selected = null, marker = null) {
  if (!doc && !draft) {
    page.wallLayer?.remove();
    page.wallLayer = null;
    return;
  }
  if (!page.wallLayer) {
    page.wallLayer = svg('svg', { class: 'inkcad-layer', 'aria-hidden': 'true', width: '100%', height: '100%' });
    page.wrapper.appendChild(page.wallLayer);
  }
  const space = cadPageSpace(state, page);
  const unit = normalizeCadUnit(state.cadUnit);
  const nodes = document.createDocumentFragment();
  const vertices = new Map();
  for (const { arc, a, b, d } of arcScene(doc, space)) {
    nodes.append(svg('path', { d, fill: 'none', stroke: arc.id === selected ? '#0d9488' : 'currentColor',
      'stroke-width': arc.id === selected ? 3.5 : 2.6, 'stroke-linecap': 'round' }));
    vertices.set(arc.p1, a);
    vertices.set(arc.p2, b);
  }
  const lines = wallScene(doc, space, unit);
  if (draft) {
    const a = space.modelToPage(draft.start), b = space.modelToPage(draft.end);
    const mm = Math.hypot(draft.end.x - draft.start.x, draft.end.y - draft.start.y);
    lines.push({ a, b, draft: true, label: { x: (a.x+b.x)/2, y: (a.y+b.y)/2 - 16 },
      text: formatCadLength(mm / UNIT_TO_MM[unit], unit) });
  }
  for (const { seg, a, b, label, text, constraint, draft: preview } of lines) {
    const active = preview || seg.id === selected || selected?.segA === seg.id || selected?.segB === seg.id;
    nodes.append(svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: active ? '#0d9488' : 'currentColor', 'stroke-width': active ? 3.5 : 2.6,
      'stroke-linecap': 'round', 'stroke-dasharray': preview ? '6 4' : 'none' }));
    if (seg) {
      vertices.set(seg.p1, a);
      vertices.set(seg.p2, b);
    }
    if (state.cadShowDimensions !== false || preview) {
      const node = svg('text', { x: label.x, y: label.y, 'text-anchor': 'middle',
        'dominant-baseline': 'central', class: constraint || preview ? 'quota' : 'estimate' });
      node.textContent = (constraint || preview ? '' : '≈ ') + text;
      nodes.append(node);
    }
  }
  const visible = new Map(lines.filter(l => l.seg).map(l => [l.seg.id, l]));
  const badges = new Map();
  function badge(id, text) {
    if (!badges.has(id)) badges.set(id, []);
    badges.get(id).push(text);
  }
  let pairIndex = 0;
  for (const c of doc.constraints) {
    if (c.type === 'horizontal' || c.type === 'vertical') badge(c.seg, c.type === 'horizontal' ? 'H' : 'V');
    if (c.type === 'fixed' && vertices.has(c.p)) {
      const { x, y } = vertices.get(c.p);
      nodes.append(svg('rect', { x: x - 7, y: y - 7, width: 14, height: 14,
        class: 'inkcad-constraint', stroke: '#d97706', 'stroke-width': 2, fill: 'none' }));
    }
    if (!visible.has(c.segA) || !visible.has(c.segB)) continue;
    if (c.type === 'parallel' || c.type === 'perpendicular') {
      const text = (c.type === 'parallel' ? '∥' : '⊥') + (++pairIndex);
      badge(c.segA, text);
      badge(c.segB, text);
    }
    if (c.type === 'angle' && state.cadShowDimensions !== false) {
      const { d, label } = angleGeometry(doc, c, space);
      if (d) nodes.append(svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 }));
      const node = svg('text', { ...label, class: 'quota', 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      node.textContent = angleText(c.value, state.cadAngleUnit);
      nodes.append(node);
    }
  }
  for (const [id, symbols] of badges) {
    const edge = visible.get(id);
    if (!edge) continue;
    const { a, b, label } = edge;
    const node = svg('text', { x: a.x + b.x - label.x, y: a.y + b.y - label.y,
      class: 'inkcad-constraint', 'text-anchor': 'middle', 'dominant-baseline': 'central' });
    node.textContent = symbols.join(' ');
    nodes.append(node);
  }
  for (const p of vertices.values()) {
    nodes.append(svg('circle', { cx: p.x, cy: p.y, r: 4, fill: 'white', stroke: '#0d9488', 'stroke-width': 2 }));
  }
  if (marker) {
    const { x, y } = space.modelToPage(marker.point);
    nodes.append(svg('circle', { cx: x, cy: y, r: marker.radius, stroke: marker.color,
      fill: marker.color + '22', 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke' }));
  }
  page.wallLayer.replaceChildren(nodes);
}

export function refreshWallLayers() {
  for (const page of state.pages) if (page.inkCad || page.wallLayer) renderPageWalls(page);
}
