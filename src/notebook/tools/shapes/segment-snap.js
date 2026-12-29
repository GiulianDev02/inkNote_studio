/**
 * @module tools/shapes/segment-snap
 *
 * Logica pura (zero DOM / zero state globale) per punti di snap geometrici stile AutoCAD (OSNAP):
 *   - Estremi (vertici di linee, triangoli, rettangoli/quadrilateri e quadranti di cerchi/ellissi)
 *   - Punto medio (centro di linee e lati dei poligoni)
 * Si applica esclusivamente a tratti riconosciuti come linee o forme geometriche (`isShape === true`).
 */

import {
  detectEditableShapeGeometry,
  extractEllipseGeometry
} from '../selection/selection-shape-edit.js';

export const DEFAULT_OSNAP_RADIUS_SCREEN_PX = 12;

export const OSNAP_COLORS = Object.freeze({
  endpoint: '#10b981',
  midpoint: '#f59e0b',
  center: '#0ea5e9'
});

/**
 * Converte il raggio di snap da pixel schermo in coordinate logiche pagina,
 * mantenendo la sensibilità costante a qualsiasi livello di zoom.
 */
export function resolveSegmentSnapRadiusPage(scale = 1, screenRadiusPx = DEFAULT_OSNAP_RADIUS_SCREEN_PX) {
  const safeScale = Number.isFinite(scale) && scale > 0 ? Math.max(0.25, scale) : 1;
  const r = Number.isFinite(screenRadiusPx) && screenRadiusPx > 0
    ? screenRadiusPx
    : DEFAULT_OSNAP_RADIUS_SCREEN_PX;
  return Math.max(4, Math.min(36, r / safeScale));
}

function _pushUniqueTarget(out, x, y, type) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  for (let i = 0; i < out.length; i++) {
    const t = out[i];
    if (t.type === type && Math.hypot(t.x - x, t.y - y) <= 0.5) {
      return;
    }
  }
  out.push({ x, y, type });
}

/**
 * Estrae i punti di snap geometrici (`endpoint` / `midpoint` / `center`) esclusivamente
 * da linee e forme geometriche già presenti nella pagina (`stroke.isShape === true`).
 */
export function extractShapeSnapTargets(strokes, {
  excludeStroke = null,
  excludeStrokes = null,
  snapEndpoints = true,
  snapMidpoints = true,
  snapCenters = undefined
} = {}) {
  const effectiveSnapCenters = snapCenters !== undefined
    ? Boolean(snapCenters)
    : Boolean(snapEndpoints || snapMidpoints);
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  if (!snapEndpoints && !snapMidpoints && !effectiveSnapCenters) return [];

  const excludedSet = Array.isArray(excludeStrokes) && excludeStrokes.length > 0
    ? new Set(excludeStrokes)
    : null;

  const targets = [];
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    if (!stroke || stroke === excludeStroke || (excludedSet && excludedSet.has(stroke)) || stroke.isShape !== true) continue;
    const pts = stroke.points;
    if (!Array.isArray(pts) || pts.length < 2) continue;

    const geo = detectEditableShapeGeometry([stroke]);
    if (geo && Array.isArray(geo.vertices) && geo.vertices.length >= 2) {
      const verts = geo.vertices;
      if (snapEndpoints) {
        for (let v = 0; v < verts.length; v++) {
          _pushUniqueTarget(targets, verts[v].x, verts[v].y, 'endpoint');
        }
      }
      if (snapMidpoints) {
        if (geo.closed && verts.length >= 3) {
          for (let v = 0; v < verts.length; v++) {
            const a = verts[v];
            const b = verts[(v + 1) % verts.length];
            _pushUniqueTarget(targets, (a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 'midpoint');
          }
        } else if (verts.length === 2) {
          _pushUniqueTarget(
            targets,
            (verts[0].x + verts[1].x) * 0.5,
            (verts[0].y + verts[1].y) * 0.5,
            'midpoint'
          );
        }
      }
      continue;
    }

    if (snapEndpoints || effectiveSnapCenters) {
      const ellipse = extractEllipseGeometry(pts);
      if (ellipse) {
        if (snapEndpoints) {
          const { n, e, s, w } = ellipse.cardinals;
          _pushUniqueTarget(targets, n.x, n.y, 'endpoint');
          _pushUniqueTarget(targets, e.x, e.y, 'endpoint');
          _pushUniqueTarget(targets, s.x, s.y, 'endpoint');
          _pushUniqueTarget(targets, w.x, w.y, 'endpoint');
        }
        if (effectiveSnapCenters) {
          _pushUniqueTarget(targets, ellipse.center.x, ellipse.center.y, 'center');
        }
      }
    }
  }
  return targets;
}

/**
 * Trova il miglior punto di snap entro `radius` con priorità:
 *   1. Estremo (`endpoint`)
 *   2. Centro (`center`)
 *   3. Punto medio (`midpoint`)
 */
export function findBestSegmentSnapPoint(point, targets, {
  radius = DEFAULT_OSNAP_RADIUS_SCREEN_PX,
  snapEndpoints = true,
  snapMidpoints = true,
  snapCenters = undefined
} = {}) {
  const effectiveSnapCenters = snapCenters !== undefined
    ? Boolean(snapCenters)
    : Boolean(snapEndpoints || snapMidpoints);
  if (!point || !Array.isArray(targets) || targets.length === 0) return null;
  if (!snapEndpoints && !snapMidpoints && !effectiveSnapCenters) return null;
  if (!Number.isFinite(radius) || radius <= 0) return null;

  const rSq = radius * radius;
  let bestEnd = null;
  let bestEndSq = rSq;
  let bestCenter = null;
  let bestCenterSq = rSq;
  let bestMid = null;
  let bestMidSq = rSq;

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (t.type === 'endpoint') {
      if (!snapEndpoints) continue;
      const dx = t.x - point.x;
      const dy = t.y - point.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestEndSq) {
        bestEndSq = dSq;
        bestEnd = t;
      }
    } else if (t.type === 'center') {
      if (!effectiveSnapCenters) continue;
      const dx = t.x - point.x;
      const dy = t.y - point.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestCenterSq) {
        bestCenterSq = dSq;
        bestCenter = t;
      }
    } else if (t.type === 'midpoint') {
      if (!snapMidpoints) continue;
      const dx = t.x - point.x;
      const dy = t.y - point.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestMidSq) {
        bestMidSq = dSq;
        bestMid = t;
      }
    }
  }

  if (bestEnd) {
    return {
      x: bestEnd.x,
      y: bestEnd.y,
      type: 'endpoint',
      dist: Math.sqrt(bestEndSq)
    };
  }
  if (bestCenter) {
    return {
      x: bestCenter.x,
      y: bestCenter.y,
      type: 'center',
      dist: Math.sqrt(bestCenterSq)
    };
  }
  if (bestMid) {
    return {
      x: bestMid.x,
      y: bestMid.y,
      type: 'midpoint',
      dist: Math.sqrt(bestMidSq)
    };
  }
  return null;
}

/**
 * Aggancia inizio e fine di una linea dritta riconosciuta al rilascio,
 * impedendo il collasso su uno stesso punto se la linea aveva lunghezza reale.
 */
export function snapEndpointsToTargets(startPt, endPt, targets, opts = {}) {
  if (!startPt || !endPt) {
    return { start: startPt, end: endPt, startSnap: null, endSnap: null, changed: false };
  }
  const startSnap = findBestSegmentSnapPoint(startPt, targets, opts);
  const endSnap = findBestSegmentSnapPoint(endPt, targets, opts);

  let nextStart = startSnap ? { x: startSnap.x, y: startSnap.y } : { x: startPt.x, y: startPt.y };
  let nextEnd = endSnap ? { x: endSnap.x, y: endSnap.y } : { x: endPt.x, y: endPt.y };
  let finalStartSnap = startSnap;
  let finalEndSnap = endSnap;

  const origLen = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
  if (origLen >= 10 && Math.hypot(nextEnd.x - nextStart.x, nextEnd.y - nextStart.y) < 4) {
    // Mantieni solo lo snap più vicino se entrambi finirebbero sullo stesso punto
    if (startSnap && endSnap) {
      if (startSnap.dist <= endSnap.dist) {
        nextEnd = { x: endPt.x, y: endPt.y };
        finalEndSnap = null;
      } else {
        nextStart = { x: startPt.x, y: startPt.y };
        finalStartSnap = null;
      }
    } else if (startSnap) {
      nextStart = { x: startPt.x, y: startPt.y };
      finalStartSnap = null;
    } else if (endSnap) {
      nextEnd = { x: endPt.x, y: endPt.y };
      finalEndSnap = null;
    }
  }

  return {
    start: nextStart,
    end: nextEnd,
    startSnap: finalStartSnap,
    endSnap: finalEndSnap,
    changed: Boolean(finalStartSnap || finalEndSnap)
  };
}

export function formatSnapBadgeSuffix(snap) {
  if (!snap) return '';
  if (snap.type === 'endpoint') return ' · Estremo';
  if (snap.type === 'center') return ' · Centro';
  if (snap.type === 'midpoint') return ' · Medio';
  return '';
}

/**
 * Disegna il marcatore visivo stile CAD moderno (OSNAP):
 *   - Quadrato smussato smeraldo con punto centrale per Estremo / Quadrante (`endpoint`)
 *   - Triangolo equilatero ambra con punto centrale per Punto medio (`midpoint`)
 *   - Cerchio azzurro con punto centrale per Centro (`center`)
 */
export function drawSegmentSnapMarker(ctx, snap, scale = 1) {
  if (!ctx || !snap || !Number.isFinite(snap.x) || !Number.isFinite(snap.y)) return;
  const safeScale = Number.isFinite(scale) && scale > 0
    ? Math.max(0.25, Math.min(8, scale))
    : 1;
  const isMid = snap.type === 'midpoint';
  const isCenter = snap.type === 'center';
  const strokeColor = isMid ? '#d97706' : (isCenter ? '#0284c7' : '#059669');
  const accentColor = isMid ? OSNAP_COLORS.midpoint : (isCenter ? OSNAP_COLORS.center : OSNAP_COLORS.endpoint);
  const fillColor = isMid
    ? 'rgba(245, 158, 11, 0.14)'
    : (isCenter ? 'rgba(14, 165, 233, 0.14)' : 'rgba(16, 185, 129, 0.14)');
  const haloWidth = 2.8 / safeScale;
  const lineWidth = 1.5 / safeScale;
  const dotR = 1.25 / safeScale;

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (isMid) {
    const h = 5.8 / safeScale;
    const topY = snap.y - h * 1.1;
    const baseY = snap.y + h * 0.68;
    const halfBase = h * 1.02;
    ctx.moveTo(snap.x, topY);
    ctx.lineTo(snap.x + halfBase, baseY);
    ctx.lineTo(snap.x - halfBase, baseY);
    ctx.closePath();
  } else if (isCenter) {
    const r = 5.1 / safeScale;
    ctx.arc(snap.x, snap.y, r, 0, Math.PI * 2);
  } else {
    const half = 5.1 / safeScale;
    const r = Math.min(half * 0.35, 1.6 / safeScale);
    const x = snap.x - half;
    const y = snap.y - half;
    const w = half * 2;
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + w - r);
    ctx.quadraticCurveTo(x + w, y + w, x + w - r, y + w);
    ctx.lineTo(x + r, y + w);
    ctx.quadraticCurveTo(x, y + w, x, y + w - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  ctx.fillStyle = fillColor;
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.lineWidth = haloWidth;
  ctx.stroke();

  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = lineWidth;
  ctx.stroke();

  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.arc(snap.x, snap.y, dotR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
