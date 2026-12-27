/**
 * @module notebook/tools/text-erase-hit
 *
 * Funzioni pure (zero DOM / zero store globale) per verificare l'intersezione
 * tra gomma o scarabocchio e tutte le caselle di testo (`pageData.textBoxes`),
 * incluse le caselle ruotate e i simboli tipografici compatti.
 */

import {
  getTextBoxAABB,
  getTextBoxDimensions,
  mergeDirtyBBox,
  toTextBoxLocalPoint
} from '../render/stroke-geometry.js';

const SCRIBBLE_TEXT_HIT_RADIUS = 6;
const SCRIBBLE_TEXT_BBOX_PAD = 12;

/**
 * Ritorna true se il segmento [ax, ay] -> [bx, by] interseca o tocca il rettangolo
 * assiale [minX, minY, maxX, maxY] (algoritmo Liang-Barsky esatto).
 */
export function segmentIntersectsAABB(ax, ay, bx, by, minX, minY, maxX, maxY) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;

  const p = [-dx, dx, -dy, dy];
  const q = [ax - minX, maxX - ax, ay - minY, maxY - ay];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return false;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

/**
 * Verifica se almeno un punto (o segmento consecutivo) del batch della gomma
 * colpisce la casella di testo `tb` espansa di `radius`.
 */
export function doesEraserBatchHitTextBox(tb, points, radius) {
  if (!tb || !Array.isArray(points) || points.length === 0) return false;
  const r = Math.max(0, Number.isFinite(radius) ? radius : 0);
  const { w, h } = getTextBoxDimensions(tb);
  const minX = tb.x - r;
  const minY = tb.y - r;
  const maxX = tb.x + w + r;
  const maxY = tb.y + h + r;

  // Quick AABB reject before rotating points into box-local space.
  const aabb = getTextBoxAABB(tb);
  if (aabb) {
    let anyClose = false;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (p.x >= aabb.minX - r && p.x <= aabb.maxX + r && p.y >= aabb.minY - r && p.y <= aabb.maxY + r) {
        anyClose = true;
        break;
      }
    }
    if (!anyClose && points.length > 1) {
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (segmentIntersectsAABB(a.x, a.y, b.x, b.y, aabb.minX - r, aabb.minY - r, aabb.maxX + r, aabb.maxY + r)) {
          anyClose = true;
          break;
        }
      }
    }
    if (!anyClose) return false;
  }

  for (let i = 0; i < points.length; i++) {
    const lp = toTextBoxLocalPoint(points[i], tb);
    if (lp.x >= minX && lp.x <= maxX && lp.y >= minY && lp.y <= maxY) {
      return true;
    }
  }
  if (points.length > 1) {
    let prev = toTextBoxLocalPoint(points[0], tb);
    for (let i = 1; i < points.length; i++) {
      const curr = toTextBoxLocalPoint(points[i], tb);
      if (segmentIntersectsAABB(prev.x, prev.y, curr.x, curr.y, minX, minY, maxX, maxY)) {
        return true;
      }
      prev = curr;
    }
  }
  return false;
}

/**
 * Ritorna gli indici delle caselle di testo in `pageData.textBoxes` intersecate
 * dal percorso dello scarabocchio (a partire dall'indice `from`).
 */
export function findTextBoxesIntersectingScribble(scribblePoints, pageData, physScale = 1.0, from = 0) {
  const boxes = pageData?.textBoxes;
  if (!Array.isArray(scribblePoints) || scribblePoints.length === 0 || !Array.isArray(boxes) || boxes.length === 0) {
    return [];
  }

  const effHitRadius = Math.max(3.5, Math.min(12, SCRIBBLE_TEXT_HIT_RADIUS / Math.max(0.5, physScale)));
  const effBboxPad = Math.max(SCRIBBLE_TEXT_BBOX_PAD, effHitRadius + 8);
  const startIdx = Math.max(0, from);

  let sbMinX = Infinity;
  let sbMaxX = -Infinity;
  let sbMinY = Infinity;
  let sbMaxY = -Infinity;
  for (let i = startIdx; i < scribblePoints.length; i++) {
    const p = scribblePoints[i];
    if (!p) continue;
    if (p.x < sbMinX) sbMinX = p.x;
    if (p.x > sbMaxX) sbMaxX = p.x;
    if (p.y < sbMinY) sbMinY = p.y;
    if (p.y > sbMaxY) sbMaxY = p.y;
  }
  if (!Number.isFinite(sbMinX)) return [];
  sbMinX -= effBboxPad;
  sbMaxX += effBboxPad;
  sbMinY -= effBboxPad;
  sbMaxY += effBboxPad;

  const hits = [];
  for (let i = 0; i < boxes.length; i++) {
    const tb = boxes[i];
    if (!tb) continue;
    const aabb = getTextBoxAABB(tb);
    if (!aabb) continue;
    if (aabb.maxX < sbMinX || aabb.minX > sbMaxX || aabb.maxY < sbMinY || aabb.minY > sbMaxY) continue;

    const { w, h } = getTextBoxDimensions(tb);
    const minX = tb.x - effHitRadius;
    const minY = tb.y - effHitRadius;
    const maxX = tb.x + w + effHitRadius;
    const maxY = tb.y + h + effHitRadius;

    let hit = false;
    const subPoints = startIdx === 0 ? scribblePoints : scribblePoints.slice(startIdx);
    if (subPoints.length === 1) {
      const lp = toTextBoxLocalPoint(subPoints[0], tb);
      hit = lp.x >= minX && lp.x <= maxX && lp.y >= minY && lp.y <= maxY;
    } else {
      let prev = toTextBoxLocalPoint(subPoints[0], tb);
      if (prev.x >= minX && prev.x <= maxX && prev.y >= minY && prev.y <= maxY) {
        hit = true;
      }
      for (let s = 1; s < subPoints.length && !hit; s++) {
        const curr = toTextBoxLocalPoint(subPoints[s], tb);
        if (segmentIntersectsAABB(prev.x, prev.y, curr.x, curr.y, minX, minY, maxX, maxY)) {
          hit = true;
        }
        prev = curr;
      }
    }
    if (hit) hits.push(i);
  }
  return hits;
}

/**
 * Espande `dirtyRect` per coprire l'area della casella di testo eliminata.
 */
export function includeErasedTextBox(rect, tb, pad = 12) {
  if (!tb) return rect;
  const aabb = getTextBoxAABB(tb);
  if (!aabb) return rect;
  return mergeDirtyBBox(rect, aabb.minX - pad, aabb.maxX + pad, aabb.minY - pad, aabb.maxY + pad);
}
