/**
 * Calcolo geometrico puro di raccordo tangente (fillet) tra due segmenti
 * che condividono un vertice. Supporta sia l'anteprima sia l'inserimento
 * con vincoli di tangenza e raggio nello schizzo parametrico.
 */

import { getPoint, getSegment, addPoint, addArc, addConstraint } from './model.js';

const EPS = 1e-6;

/**
 * Calcola la geometria esatta di un raccordo tangente di raggio `radius`
 * sullo spigolo condiviso tra `segA` e `segB` senza modificare lo schizzo.
 */
export function computeCornerFillet(sketch, segAId, segBId, radius) {
  const segA = getSegment(sketch, segAId);
  const segB = getSegment(sketch, segBId);
  if (!segA || !segB || segA.id === segB.id || segA.layerId !== segB.layerId) return null;

  let cornerId = null, otherAId = null, otherBId = null;
  if (segA.p1 === segB.p1) { cornerId = segA.p1; otherAId = segA.p2; otherBId = segB.p2; }
  else if (segA.p1 === segB.p2) { cornerId = segA.p1; otherAId = segA.p2; otherBId = segB.p1; }
  else if (segA.p2 === segB.p1) { cornerId = segA.p2; otherAId = segA.p1; otherBId = segB.p2; }
  else if (segA.p2 === segB.p2) { cornerId = segA.p2; otherAId = segA.p1; otherBId = segB.p1; }
  if (!cornerId) return null;

  const V = getPoint(sketch, cornerId);
  const A = getPoint(sketch, otherAId);
  const B = getPoint(sketch, otherBId);
  if (!V || !A || !B) return null;

  const ax = A.x - V.x, ay = A.y - V.y;
  const bx = B.x - V.x, by = B.y - V.y;
  const lenA = Math.hypot(ax, ay), lenB = Math.hypot(bx, by);
  if (lenA < EPS || lenB < EPS) return null;

  const uax = ax / lenA, uay = ay / lenA;
  const ubx = bx / lenB, uby = by / lenB;
  const cos = Math.max(-1, Math.min(1, uax * ubx + uay * uby));
  const theta = Math.acos(cos);
  // Segmenti collineari o sovrapposti: nessun raccordo valido
  if (theta < 0.05 || Math.PI - theta < 0.05) return null;

  const halfTan = Math.tan(theta * 0.5);
  const maxDist = Math.min(lenA, lenB) * 0.92;
  const maxRadius = maxDist * halfTan;
  if (!Number.isFinite(radius) || radius <= 0 || maxRadius <= EPS) return null;
  const r = Math.min(radius, maxRadius);
  const trimDist = r / halfTan;
  const centerDist = r / Math.sin(theta * 0.5);

  const bisX = uax + ubx, bisY = uay + uby;
  const bisLen = Math.hypot(bisX, bisY);
  if (bisLen < EPS) return null;

  const cx = V.x + (bisX / bisLen) * centerDist;
  const cy = V.y + (bisY / bisLen) * centerDist;
  const tAx = V.x + uax * trimDist;
  const tAy = V.y + uay * trimDist;
  const tBx = V.x + ubx * trimDist;
  const tBy = V.y + uby * trimDist;

  const cross = uax * uby - uay * ubx;
  const ang1 = Math.atan2(tAy - cy, tAx - cx);
  const ang2 = Math.atan2(tBy - cy, tBx - cx);
  let sweep = ang2 - ang1;
  while (sweep <= -Math.PI) sweep += 2 * Math.PI;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  const ccw = sweep >= 0;

  return {
    cornerId,
    segAId: segA.id,
    segBId: segB.id,
    otherAId,
    otherBId,
    corner: { x: V.x, y: V.y },
    center: { x: cx, y: cy },
    tA: { x: tAx, y: tAy },
    tB: { x: tBx, y: tBy },
    radius: r,
    maxRadius,
    trimDist,
    angleRad: theta,
    startAngle: ang1,
    endAngle: ang2,
    ccw,
    midPoint: {
      x: cx + Math.cos(ang1 + sweep * 0.5) * r,
      y: cy + Math.sin(ang1 + sweep * 0.5) * r
    },
    cross
  };
}

/**
 * Applica realmente un raccordo tangente sullo spigolo condiviso tra `segA` e `segB`:
 * accorcia i due segmenti, aggiunge i punti di tangenza + centro + arco e registra
 * i vincoli di raggio e tangenza.
 */
export function applyCornerFillet(sketch, segAId, segBId, radius) {
  const f = computeCornerFillet(sketch, segAId, segBId, radius);
  if (!f || radius > f.maxRadius) return null;
  // Keep rejecting an angle dimension whose shared vertex would disappear.
  if (sketch.constraints.some(c =>
    c.type === 'angle' && [c.segA, c.segB].includes(segAId) && [c.segA, c.segB].includes(segBId)
  )) return null;
  const keepCornerConstraint = sketch.constraints.some(c =>
    (c.type === 'fixed' && c.p === f.cornerId) ||
    (['coincident', 'diagonal'].includes(c.type) && (c.p1 === f.cornerId || c.p2 === f.cornerId)) ||
    (c.type === 'pointOnLine' && c.p === f.cornerId)
  );
  const segA = getSegment(sketch, segAId);
  const segB = getSegment(sketch, segBId);

  const pTA = addPoint(sketch, f.tA.x, f.tA.y);
  const pTB = addPoint(sketch, f.tB.x, f.tB.y);
  const pC = addPoint(sketch, f.center.x, f.center.y);

  // Sostituisce il vecchio vertice sui due segmenti coi punti di tangenza
  if (segA.p1 === f.cornerId) segA.p1 = pTA.id;
  else segA.p2 = pTA.id;
  if (segB.p1 === f.cornerId) segB.p1 = pTB.id;
  else segB.p2 = pTB.id;

  // Conserva lo spigolo teorico come punto di costruzione se vincolato o condiviso.
  const usedByOther = sketch.segments.some(s => s.p1 === f.cornerId || s.p2 === f.cornerId) ||
    sketch.arcs.some(a => a.cx === f.cornerId || a.p1 === f.cornerId || a.p2 === f.cornerId);
  if (keepCornerConstraint) {
    const cornerPt = getPoint(sketch, f.cornerId);
    if (cornerPt && !usedByOther) cornerPt.virtual = true;
    addConstraint(sketch, { type: 'pointOnLine', p: f.cornerId, seg: segA.id });
    addConstraint(sketch, { type: 'pointOnLine', p: f.cornerId, seg: segB.id });
  } else if (!usedByOther) {
    sketch.points = sketch.points.filter(p => p.id !== f.cornerId);
    if (sketch.anchorPointId === f.cornerId) sketch.anchorPointId = f.otherAId;
  }

  const arc = addArc(sketch, {
    layerId: segA.layerId,
    cx: pC.id,
    p1: pTA.id,
    p2: pTB.id,
    r: f.radius,
    ccw: f.ccw,
    isFillet: true,
    segA: segA.id,
    segB: segB.id
  });

  // Vincoli di raggio e tangenza rispetto ai due segmenti
  addConstraint(sketch, { type: 'radius', arc: arc.id, value: f.radius });
  addConstraint(sketch, { type: 'tangent', seg: segA.id, arc: arc.id });
  addConstraint(sketch, { type: 'tangent', seg: segB.id, arc: arc.id });

  return { arc, fillet: f };
}
