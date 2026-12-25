import { getStrokeBaseSize } from '../render/canvas-helpers.js';
import { fastHypot } from '../../shared/core/helpers.js';
import { pointStride } from '../../shared/persistence/point-format.js';
import { querySpatialIndicesForRect } from '../ink-engine/spatial-index.js';
import { getRawStrokeBBox } from '../render/stroke-geometry.js';

const SCRIBBLE_HIT_RADIUS = 6;
const SCRIBBLE_BBOX_PAD = 16;
const SCRIBBLE_STROKE_WEIGHT = 0.6;

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.0001) {
    const ex = px - ax, ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const cx = ax + t * dx, cy = ay + t * dy;
  const ex = px - cx, ey = py - cy;
  return ex * ex + ey * ey;
}

export function findStrokesIntersectingScribble(scribblePoints, pageData, physScale = 1.0, from = 0) {
  if (scribblePoints.length === 0 || pageData.strokes.length === 0) return [];

  const effHitRadius = Math.max(3.5, Math.min(12, SCRIBBLE_HIT_RADIUS / Math.max(0.5, physScale)));
  const effBboxPad = Math.max(SCRIBBLE_BBOX_PAD, effHitRadius + 10);

  let sbMinX = Infinity, sbMaxX = -Infinity, sbMinY = Infinity, sbMaxY = -Infinity;
  for (let i = from; i < scribblePoints.length; i++) {
    const p = scribblePoints[i];
    if (p.x < sbMinX) sbMinX = p.x; if (p.x > sbMaxX) sbMaxX = p.x;
    if (p.y < sbMinY) sbMinY = p.y; if (p.y > sbMaxY) sbMaxY = p.y;
  }
  sbMinX -= effBboxPad; sbMaxX += effBboxPad;
  sbMinY -= effBboxPad; sbMaxY += effBboxPad;

  const segCount = Math.max(0, scribblePoints.length - from - 1);
  const segAX = new Float64Array(segCount);
  const segAY = new Float64Array(segCount);
  const segBX = new Float64Array(segCount);
  const segBY = new Float64Array(segCount);
  const segMidX = new Float64Array(segCount);
  const segMidY = new Float64Array(segCount);
  const segHalfLen = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const a = scribblePoints[from + i];
    const b = scribblePoints[from + i + 1];
    segAX[i] = a.x;
    segAY[i] = a.y;
    segBX[i] = b.x;
    segBY[i] = b.y;
    segMidX[i] = (a.x + b.x) * 0.5;
    segMidY[i] = (a.y + b.y) * 0.5;
    segHalfLen[i] = fastHypot(b.x - a.x, b.y - a.y) * 0.5;
  }

  const candidateIndices = querySpatialIndicesForRect(
    pageData,
    { minX: sbMinX, maxX: sbMaxX, minY: sbMinY, maxY: sbMaxY },
    effBboxPad + 32
  );
  const targets = [];
  for (let k = 0; k < candidateIndices.length; k++) {
    const stroke = pageData.strokes[candidateIndices[k]];
    if (!stroke) continue;
    const raw = getRawStrokeBBox(stroke);
    if (!raw) continue;
    if (raw.maxX < sbMinX || raw.minX > sbMaxX || raw.maxY < sbMinY || raw.minY > sbMaxY) continue;

    const strokeR = getStrokeBaseSize(stroke) * SCRIBBLE_STROKE_WEIGHT;
    const threshold = effHitRadius + strokeR;
    const thresholdSq = threshold * threshold;

    let hit = false;
    const source = stroke._deferredPoints;
    const stride = source ? pointStride(source) : 0;
    const pts = source ? null : stroke.points;
    const count = source ? source.count : pts.length;
    for (let pIdx = 0; pIdx < count; pIdx++) {
      const x = source ? source.packed[pIdx * stride] : pts[pIdx].x;
      const y = source ? source.packed[pIdx * stride + 1] : pts[pIdx].y;
      for (let i = 0; i < segCount; i++) {
        const quickR = segHalfLen[i] + threshold;
        const dmx = x - segMidX[i];
        const dmy = y - segMidY[i];
        if (dmx * dmx + dmy * dmy > quickR * quickR) continue;

        const dSq = pointToSegmentDistSq(x, y, segAX[i], segAY[i], segBX[i], segBY[i]);
        if (dSq < thresholdSq) { hit = true; break; }
      }
      if (hit) break;
    }
    if (hit) targets.push(candidateIndices[k]);
  }
  return targets;
}
