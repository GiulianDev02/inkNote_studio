/**
 * @module notebook/tools/filters/post-compaction
 *
 * Compattazione collineare leggera post-`pointerup` (zero lag in scrittura):
 *   - Rimuove punti intermedi ridondanti lungo segmenti quasi rettilinei
 *   - Preserva sempre gli estremi, gli spigoli/inversioni, le variazioni di pressione
 *     (`pressureTol`) e inclinazione (`tiltTolDeg`) rispetto all'interpolazione lineare
 *   - Limita la lunghezza massima della corda (`maxSpanPx`) per mantenere omogenee
 *     le tangenti delle spline Centripetal Catmull-Rom
 */

export const DEFAULT_POST_COMPACTION_POS_TOL_PX = 0.18;
export const DEFAULT_POST_COMPACTION_PRESSURE_TOL = 0.015;
export const DEFAULT_POST_COMPACTION_TILT_TOL_DEG = 2.0;
export const DEFAULT_POST_COMPACTION_TWIST_TOL_DEG = 3.0;
export const DEFAULT_POST_COMPACTION_MAX_SPAN_PX = 22;

function _shortestAngleDeltaDeg(a, b) {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function _isSpanCollapsible(points, anchorIdx, endIdx, {
  posTolPx,
  pressureTol,
  tiltTolDeg,
  twistTolDeg,
  maxSpanPx
}) {
  const a = points[anchorIdx];
  const c = points[endIdx];
  if (!a || !c) return false;

  const dx = c.x - a.x;
  const dy = c.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq > maxSpanPx * maxSpanPx) return false;

  const aP = Number.isFinite(a.pressure) ? a.pressure : 0.5;
  const cP = Number.isFinite(c.pressure) ? c.pressure : 0.5;
  const aTx = Number.isFinite(a.tiltX) ? a.tiltX : 0;
  const cTx = Number.isFinite(c.tiltX) ? c.tiltX : 0;
  const aTy = Number.isFinite(a.tiltY) ? a.tiltY : 0;
  const cTy = Number.isFinite(c.tiltY) ? c.tiltY : 0;
  const aTw = Number.isFinite(a.twist) ? a.twist : 0;
  const cTw = Number.isFinite(c.twist) ? c.twist : 0;
  const acTwDelta = _shortestAngleDeltaDeg(aTw, cTw);

  if (lenSq <= 1e-8) {
    for (let k = anchorIdx + 1; k < endIdx; k++) {
      const b = points[k];
      if (!b) return false;
      const bdx = b.x - a.x;
      const bdy = b.y - a.y;
      if (bdx * bdx + bdy * bdy > posTolPx * posTolPx) return false;
      const bP = Number.isFinite(b.pressure) ? b.pressure : 0.5;
      if (Math.abs(bP - aP) > pressureTol) return false;
      if (Math.abs((b.tiltX || 0) - aTx) > tiltTolDeg) return false;
      if (Math.abs((b.tiltY || 0) - aTy) > tiltTolDeg) return false;
      if (Math.abs(_shortestAngleDeltaDeg(aTw, Number.isFinite(b.twist) ? b.twist : 0)) > twistTolDeg) return false;
    }
    return true;
  }

  const invLenSq = 1 / lenSq;
  const posTolSqLenSq = posTolPx * posTolPx * lenSq;

  for (let k = anchorIdx + 1; k < endIdx; k++) {
    const b = points[k];
    if (!b) return false;
    const vx = b.x - a.x;
    const vy = b.y - a.y;

    // Proiezione monotona sul segmento AC: impedisce il collasso di spigoli o inversioni a U
    const dot = vx * dx + vy * dy;
    if (dot < -1e-6 || dot > lenSq + 1e-6) return false;

    // |cross(v, d)|^2 = distPerp^2 * |d|^2 (evita sqrt)
    const cross = vx * dy - vy * dx;
    if (cross * cross > posTolSqLenSq) return false;

    const u = Math.max(0, Math.min(1, dot * invLenSq));
    const bP = Number.isFinite(b.pressure) ? b.pressure : 0.5;
    const expP = aP + (cP - aP) * u;
    if (Math.abs(bP - expP) > pressureTol) return false;

    const expTx = aTx + (cTx - aTx) * u;
    const expTy = aTy + (cTy - aTy) * u;
    if (Math.abs((b.tiltX || 0) - expTx) > tiltTolDeg) return false;
    if (Math.abs((b.tiltY || 0) - expTy) > tiltTolDeg) return false;

    const bTw = Number.isFinite(b.twist) ? b.twist : 0;
    const expTw = aTw + acTwDelta * u;
    if (Math.abs(_shortestAngleDeltaDeg(expTw, bTw)) > twistTolDeg) return false;
  }

  return true;
}

export function compactStrokePointsPostWrite(points, {
  posTolPx = DEFAULT_POST_COMPACTION_POS_TOL_PX,
  pressureTol = DEFAULT_POST_COMPACTION_PRESSURE_TOL,
  tiltTolDeg = DEFAULT_POST_COMPACTION_TILT_TOL_DEG,
  twistTolDeg = DEFAULT_POST_COMPACTION_TWIST_TOL_DEG,
  maxSpanPx = DEFAULT_POST_COMPACTION_MAX_SPAN_PX,
  minPoints = 6,
  captureScale = 1.0,
  strokeSize = null
} = {}) {
  if (!Array.isArray(points) || points.length < minPoints) {
    return points;
  }

  const cs = (Number.isFinite(captureScale) && captureScale > 1.0) ? captureScale : 1.0;
  const effStrokeSize = (Number.isFinite(strokeSize) && strokeSize > 0) ? strokeSize : 0;
  const effPosTolPx = effStrokeSize > 3.0
    ? Math.min(0.26, posTolPx + (effStrokeSize - 3.0) * 0.012)
    : posTolPx;
  const n = points.length;
  const cfg = {
    posTolPx: Math.max(0.02, effPosTolPx / cs),
    pressureTol: Math.max(0.002, pressureTol),
    tiltTolDeg: Math.max(0.2, tiltTolDeg),
    twistTolDeg: Math.max(0.5, twistTolDeg),
    maxSpanPx: Math.max(4, maxSpanPx / cs)
  };

  const out = [points[0]];
  let anchorIdx = 0;

  while (anchorIdx < n - 1) {
    let bestEnd = anchorIdx + 1;
    let candidate = anchorIdx + 2;
    while (candidate < n && _isSpanCollapsible(points, anchorIdx, candidate, cfg)) {
      bestEnd = candidate;
      candidate++;
    }
    out.push(points[bestEnd]);
    anchorIdx = bestEnd;
  }

  return out.length < n ? out : points;
}
