/**
 * @module notebook/tools/shapes/number-recognition
 *
 * Logica geometrica pura (zero DOM / zero store globale) per il riconoscimento
 * delle cifre numeriche `0–9` al rilascio della penna:
 *   - 10 cifre a 1 tratto (`0, 1, 2, 3, 4, 5, 6, 7, 8, 9`)
 *   - 3 varianti naturali a 2 tratti (`4`, `5`, `7` barrato)
 *
 * Usato sia per il riconoscimento generale sia per le misure CAD.
 */

import { distSqPointToSegment } from './arrow-recognition.js';
import {
  buildCornerPolyline,
  computeMetrics,
  resamplePath
} from './math-greek-recognition.js';
import {
  resolveRecognitionPhysScale,
  scalePointsToRecognitionSpace,
  unscalePointsFromRecognitionSpace
} from './recognition-scale.js';

const SAMPLES = 40;

const DIGIT_META = Object.freeze({
  digit_0: { symbol: '0', label: '0' },
  digit_1: { symbol: '1', label: '1' },
  digit_2: { symbol: '2', label: '2' },
  digit_3: { symbol: '3', label: '3' },
  digit_4: { symbol: '4', label: '4' },
  digit_4_2stroke: { symbol: '4', label: '4' },
  digit_5: { symbol: '5', label: '5' },
  digit_5_2stroke: { symbol: '5', label: '5' },
  digit_6: { symbol: '6', label: '6' },
  digit_7: { symbol: '7', label: '7' },
  digit_7_2stroke: { symbol: '7', label: '7' },
  digit_8: { symbol: '8', label: '8' },
  digit_9: { symbol: '9', label: '9' }
});

function _skipSetFromOpts(opts) {
  const skip = opts?.skipSymbolIds;
  if (!skip) return null;
  if (skip instanceof Set) return skip;
  if (Array.isArray(skip)) return new Set(skip);
  return null;
}

function _isSkipped(skip, id) {
  return !!(skip && skip.has(id));
}

function _evalUnitCurve(unitPts, x0, y0, w, h) {
  const out = new Array(unitPts.length);
  for (let i = 0; i < unitPts.length; i++) {
    out[i] = {
      x: x0 + unitPts[i][0] * w,
      y: y0 + unitPts[i][1] * h,
      pressure: 0.5
    };
  }
  return out;
}

function _buildEllipseUnit(n = SAMPLES, startAngle = -Math.PI * 0.5, dir = -1) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = startAngle + dir * (i / n) * Math.PI * 2;
    pts.push([0.5 + 0.44 * Math.cos(a), 0.5 + 0.48 * Math.sin(a)]);
  }
  return pts;
}

function _buildArcPts(cx, cy, rx, ry, a0, a1, steps = 10) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * (i / steps);
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}

function _buildPolylineUnit(verts) {
  return resamplePath(
    verts.map(([x, y]) => ({ x, y, pressure: 0.5 })),
    SAMPLES
  ).map((p) => [p.x, p.y]);
}

function _buildCanonicalUnitTemplates() {
  const d0 = _buildEllipseUnit(SAMPLES, -Math.PI * 0.5, -1);

  const d1Hook = _buildPolylineUnit([
    [0.20, 0.28],
    [0.54, 0.02],
    [0.54, 0.98]
  ]);

  const d2 = _buildPolylineUnit([
    ..._buildArcPts(0.50, 0.27, 0.36, 0.25, Math.PI * 1.12, Math.PI * -0.05, 16),
    [0.10, 0.96],
    [0.94, 0.96]
  ]);

  const d3 = _buildPolylineUnit([
    ..._buildArcPts(0.47, 0.25, 0.38, 0.23, Math.PI * 1.16, Math.PI * 0.45, 16),
    [0.36, 0.48],
    ..._buildArcPts(0.48, 0.74, 0.40, 0.24, Math.PI * -0.45, Math.PI * 0.88, 16)
  ]);

  const d4Single = _buildPolylineUnit([
    [0.68, 0.98],
    [0.68, 0.04],
    [0.06, 0.68],
    [0.95, 0.68]
  ]);

  const d5Single = _buildPolylineUnit([
    [0.88, 0.04],
    [0.20, 0.04],
    [0.15, 0.45],
    ..._buildArcPts(0.48, 0.70, 0.40, 0.28, Math.PI * -0.68, Math.PI * 0.85, 18)
  ]);

  const d6 = _buildPolylineUnit([
    [0.74, 0.04],
    [0.44, 0.14],
    [0.20, 0.38],
    [0.12, 0.68],
    ..._buildArcPts(0.50, 0.71, 0.38, 0.27, Math.PI * 0.95, Math.PI * -0.95, 22)
  ]);

  const d7 = _buildPolylineUnit([
    [0.08, 0.05],
    [0.92, 0.05],
    [0.34, 0.97]
  ]);

  const d8 = _buildPolylineUnit([
    ..._buildArcPts(0.50, 0.24, 0.34, 0.22, -Math.PI * 0.5, -Math.PI * 1.48, 14),
    [0.50, 0.48],
    ..._buildArcPts(0.50, 0.74, 0.40, 0.24, -Math.PI * 0.48, Math.PI * 1.45, 16),
    [0.50, 0.48],
    ..._buildArcPts(0.50, 0.24, 0.34, 0.22, Math.PI * 0.45, -Math.PI * 0.5, 12)
  ]);

  const d9 = _buildPolylineUnit([
    ..._buildArcPts(0.50, 0.28, 0.36, 0.26, 0, -Math.PI * 2, 22),
    [0.86, 0.28],
    [0.80, 0.78],
    [0.62, 0.98]
  ]);

  return {
    digit_0: d0,
    digit_1: d1Hook,
    digit_2: d2,
    digit_3: d3,
    digit_4: d4Single,
    digit_5: d5Single,
    digit_6: d6,
    digit_7: d7,
    digit_8: d8,
    digit_9: d9
  };
}

const CANONICAL_UNITS = _buildCanonicalUnitTemplates();

function _normalizeUnitXY(pts, n = SAMPLES) {
  const res = resamplePath(pts, n);
  const m = computeMetrics(res);
  const w = Math.max(1e-6, m.w);
  const h = Math.max(1e-6, m.h);
  return res.map((p) => ({
    x: (p.x - m.minX) / w,
    y: (p.y - m.minY) / h
  }));
}

function _normalizeUnitTuple(unitPts, n = SAMPLES) {
  return _normalizeUnitXY(
    unitPts.map(([x, y]) => ({ x, y, pressure: 0.5 })),
    n
  );
}

function _rmsDist(a, b) {
  const n = Math.min(a.length, b.length);
  if (n === 0) return Infinity;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const dx = a[i].x - b[i].x;
    const dy = a[i].y - b[i].y;
    sumSq += dx * dx + dy * dy;
  }
  return Math.sqrt(sumSq / n);
}

function _symmetricPolylineRms(a, b, stride = 2) {
  let sum = 0;
  let cnt = 0;
  const checkDir = (src, dst) => {
    for (let i = 0; i < src.length; i += stride) {
      const p = src[i];
      let minD2 = Infinity;
      for (let j = 0; j < dst.length - 1; j++) {
        const d2 = distSqPointToSegment(p, dst[j], dst[j + 1]);
        if (d2 < minD2) minD2 = d2;
      }
      sum += minD2;
      cnt++;
    }
  };
  checkDir(a, b);
  checkDir(b, a);
  return cnt > 0 ? Math.sqrt(sum / cnt) : Infinity;
}

function _segmentsIntersect(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

function _countSelfIntersections(normPts, minGap = 5) {
  let hits = 0;
  let first = null;
  const n = normPts.length;
  for (let i = 0; i < n - 1; i++) {
    for (let j = i + minGap; j < n - 1; j++) {
      if (i === 0 && j === n - 2) continue;
      if (_segmentsIntersect(normPts[i], normPts[i + 1], normPts[j], normPts[j + 1])) {
        hits++;
        if (!first) {
          first = {
            x: (normPts[i].x + normPts[i + 1].x + normPts[j].x + normPts[j + 1].x) * 0.25,
            y: (normPts[i].y + normPts[i + 1].y + normPts[j].y + normPts[j + 1].y) * 0.25
          };
        }
      }
    }
  }
  return { count: hits, first };
}

function _totalSignedAndAbsTurn(normPts) {
  let signed = 0;
  let absSum = 0;
  let prevAng = null;
  for (let i = 1; i < normPts.length; i++) {
    const dx = normPts[i].x - normPts[i - 1].x;
    const dy = normPts[i].y - normPts[i - 1].y;
    if (Math.hypot(dx, dy) < 1e-4) continue;
    const ang = Math.atan2(dy, dx);
    if (prevAng !== null) {
      let d = ang - prevAng;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      signed += d;
      absSum += Math.abs(d);
    }
    prevAng = ang;
  }
  return { signed, absSum };
}

function _buildUnitMatchTemplates() {
  return {
    digit_0: [
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, -Math.PI * 0.5, -1)),
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, -Math.PI * 0.5, 1)),
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, -Math.PI * 0.25, -1)),
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, -Math.PI * 0.25, 1)),
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, 0, -1)),
      _normalizeUnitTuple(_buildEllipseUnit(SAMPLES, 0, 1))
    ],
    digit_1: [
      _normalizeUnitTuple(_buildPolylineUnit([[0.18, 0.30], [0.58, 0.0], [0.58, 1.0]])),
      _normalizeUnitTuple(_buildPolylineUnit([[0.15, 0.28], [0.55, 0.0], [0.55, 1.0], [0.15, 1.0], [0.95, 1.0]])),
      _normalizeUnitTuple(_buildPolylineUnit([[0.05, 0.35], [0.52, 0.0], [0.52, 1.0]]))
    ],
    digit_2: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_2),
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.10, 0.24], [0.32, 0.04], [0.68, 0.02], [0.92, 0.20], [0.85, 0.44],
        [0.52, 0.68], [0.06, 0.98], [0.98, 0.98]
      ])),
      // Variante cursiva con occhiello in basso a sinistra
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.12, 0.22], [0.46, 0.0], [0.86, 0.16], [0.78, 0.44], [0.22, 0.80],
        [0.08, 0.98], [0.32, 0.98], [0.30, 0.82], [0.12, 0.88], [0.55, 0.98], [0.96, 0.92]
      ]))
    ],
    digit_3: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_3),
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.14, 0.12], [0.62, 0.0], [0.92, 0.20], [0.76, 0.40], [0.36, 0.48],
        [0.86, 0.62], [0.94, 0.84], [0.54, 1.0], [0.10, 0.86]
      ])),
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.12, 0.04], [0.90, 0.04], [0.38, 0.44], [0.88, 0.56], [0.92, 0.82],
        [0.52, 1.0], [0.10, 0.86]
      ]))
    ],
    digit_4: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_4),
      _normalizeUnitTuple(_buildPolylineUnit([[0.72, 0.0], [0.04, 0.68], [0.98, 0.68], [0.72, 0.26], [0.72, 1.0]])),
      _normalizeUnitTuple(_buildPolylineUnit([[0.70, 1.0], [0.70, 0.0], [0.02, 0.64], [0.98, 0.64]]))
    ],
    digit_5: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_5),
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.92, 0.02], [0.18, 0.04], [0.12, 0.44], [0.64, 0.44], [0.94, 0.68],
        [0.78, 0.94], [0.40, 1.0], [0.08, 0.84]
      ])),
      // Variante scritta partendo dall'asta verticale verso il basso poi pancia
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.24, 0.02], [0.14, 0.42], [0.64, 0.42], [0.92, 0.66], [0.78, 0.92],
        [0.36, 1.0], [0.06, 0.82]
      ]))
    ],
    digit_6: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_6),
      _normalizeUnitTuple(_buildPolylineUnit([
        [0.64, 0.0], [0.22, 0.26], [0.06, 0.68], [0.28, 0.98], [0.74, 0.96],
        [0.94, 0.68], [0.68, 0.46], [0.20, 0.56], [0.10, 0.72]
      ]))
    ],
    digit_7: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_7),
      _normalizeUnitTuple(_buildPolylineUnit([[0.04, 0.04], [0.96, 0.04], [0.30, 1.0]])),
      _normalizeUnitTuple(_buildPolylineUnit([[0.06, 0.08], [0.94, 0.02], [0.48, 0.52], [0.28, 1.0]]))
    ],
    digit_8: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_8),
      // Specchiato (parte verso destra in alto)
      _normalizeUnitTuple(_buildPolylineUnit([
        ..._buildArcPts(0.50, 0.24, 0.34, 0.22, -Math.PI * 0.5, Math.PI * 0.48, 14),
        [0.50, 0.48],
        ..._buildArcPts(0.50, 0.74, 0.40, 0.24, Math.PI * 1.48, -Math.PI * 0.45, 16),
        [0.50, 0.48],
        ..._buildArcPts(0.50, 0.24, 0.34, 0.22, Math.PI * 0.55, Math.PI * 1.5, 12)
      ]))
    ],
    digit_9: [
      _normalizeUnitTuple(CANONICAL_UNITS.digit_9),
      _normalizeUnitTuple(_buildPolylineUnit([
        ..._buildArcPts(0.46, 0.27, 0.38, 0.25, 0, -Math.PI * 2, 22),
        [0.84, 0.27],
        [0.84, 1.0]
      ])),
      // Variante con gambo dritto che curva a sinistra
      _normalizeUnitTuple(_buildPolylineUnit([
        ..._buildArcPts(0.46, 0.26, 0.38, 0.24, -Math.PI * 0.25, -Math.PI * 2.25, 22),
        [0.84, 0.28],
        [0.72, 0.80],
        [0.34, 0.98]
      ]))
    ]
  };
}

const MATCH_TEMPLATES = _buildUnitMatchTemplates();

function _bestTemplateScore(normPts, templates) {
  let best = Infinity;
  for (let i = 0; i < templates.length; i++) {
    const d = _rmsDist(normPts, templates[i]);
    if (d < best) best = d;
  }
  return best;
}

function _ellipseRimError(normPts) {
  let sumSq = 0;
  for (let i = 0; i < normPts.length; i++) {
    const dx = (normPts[i].x - 0.5) / 0.5;
    const dy = (normPts[i].y - 0.5) / 0.5;
    const r = Math.hypot(dx, dy);
    const err = r - 0.96;
    sumSq += err * err;
  }
  return Math.sqrt(sumSq / normPts.length);
}

function _isStraightSegment(pts, tolRatio = 0.08, minLen = 0.05) {
  if (!pts || pts.length < 3) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < minLen) return false;
  let maxPerp = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const perp = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
    if (perp > maxPerp) maxPerp = perp;
  }
  return maxPerp <= len * tolRatio;
}

function _isHorizontalBar(pts, minLenPhys = 12, physScale = 1.0) {
  const m = computeMetrics(pts);
  if (m.w * physScale < minLenPhys) return false;
  const slope = Math.abs(pts[pts.length - 1].y - pts[0].y) / Math.max(1e-4, Math.abs(pts[pts.length - 1].x - pts[0].x));
  if (slope > 0.36) return false;
  return _isStraightSegment(pts, 0.14, 6);
}

function _isVerticalStem(pts, minLenPhys = 16, physScale = 1.0) {
  const m = computeMetrics(pts);
  if (m.h * physScale < minLenPhys) return false;
  const slope = Math.abs(pts[pts.length - 1].x - pts[0].x) / Math.max(1e-4, Math.abs(pts[pts.length - 1].y - pts[0].y));
  if (slope > 0.42) return false;
  return _isStraightSegment(pts, 0.14, 6);
}

function _isFourLStroke(pts, physScale = 1.0) {
  const m = computeMetrics(pts);
  if (m.h * physScale < 12 || m.w * physScale < 12) return false;
  const aspect = m.w / Math.max(1e-4, m.h);
  if (aspect < 0.35 || aspect > 2.6) return false;
  const norm = _normalizeUnitXY(pts, 32);
  // Orientamento canonico: inizia in alto (y < 0.35), scende fino in basso a sinistra, poi va a destra.
  const startTop = norm[0].y < 0.35 && norm[0].x < 0.72;
  const endRight = norm[norm.length - 1].x > 0.65 && norm[norm.length - 1].y > 0.55;
  if (!startTop || !endRight) return false;

  // Trova l'angolo basso-sinistra (massimo y - 0.65 * x)
  let cornerIdx = -1;
  let bestVal = -Infinity;
  for (let i = 4; i < norm.length - 4; i++) {
    const val = norm[i].y - norm[i].x * 0.65;
    if (val > bestVal) {
      bestVal = val;
      cornerIdx = i;
    }
  }
  if (cornerIdx < 4 || cornerIdx > norm.length - 5) return false;
  const corner = norm[cornerIdx];
  if (corner.y < 0.68 || corner.x > 0.42) return false;

  const leg1 = norm.slice(0, cornerIdx + 1);
  const leg2 = norm.slice(cornerIdx);
  if (!_isStraightSegment(leg1, 0.16) || !_isStraightSegment(leg2, 0.16)) return false;
  const dx2 = norm[norm.length - 1].x - corner.x;
  const dy2 = Math.abs(norm[norm.length - 1].y - corner.y);
  return dx2 > 0.45 && dy2 < 0.32;
}

function _isFiveBodyStroke(pts, physScale = 1.0) {
  const m = computeMetrics(pts);
  if (m.h * physScale < 16 || m.w * physScale < 10) return false;
  const norm = _normalizeUnitXY(pts, SAMPLES);
  const startUpperLeft = norm[0].y < 0.30 && norm[0].x < 0.65;
  const endLowerLeft = norm[norm.length - 1].y > 0.60 && norm[norm.length - 1].x < 0.62;
  if (!startUpperLeft || !endLowerLeft) return false;

  // Deve avere una pancia destra nella metà inferiore
  let maxRightBot = -Infinity;
  for (let i = Math.floor(SAMPLES * 0.35); i < Math.floor(SAMPLES * 0.85); i++) {
    if (norm[i].y > 0.45 && norm[i].x > maxRightBot) maxRightBot = norm[i].x;
  }
  if (maxRightBot < 0.72) return false;

  const score = _rmsDist(norm, MATCH_TEMPLATES.digit_5[2]);
  return score < 0.24;
}

function _isSevenBaseStroke(pts, physScale = 1.0) {
  const m = computeMetrics(pts);
  if (m.h * physScale < 18 || m.w * physScale < 10) return false;
  const aspect = m.w / Math.max(1e-4, m.h);
  if (aspect < 0.30 || aspect > 1.35) return false;
  const norm = _normalizeUnitXY(pts, SAMPLES);
  if (norm[0].y > 0.28 || norm[0].x > 0.42) return false;
  if (norm[norm.length - 1].y < 0.72 || norm[norm.length - 1].x > 0.68) return false;

  // Trova angolo in alto a destra
  let cornerIdx = -1;
  let bestVal = -Infinity;
  for (let i = 4; i < SAMPLES - 6; i++) {
    const val = norm[i].x - norm[i].y * 1.1;
    if (val > bestVal) {
      bestVal = val;
      cornerIdx = i;
    }
  }
  if (cornerIdx < 4 || cornerIdx > SAMPLES - 8) return false;
  const corner = norm[cornerIdx];
  if (corner.x < 0.68 || corner.y > 0.32) return false;
  const topSeg = norm.slice(0, cornerIdx + 1);
  const diagSeg = norm.slice(cornerIdx);
  if (!_isStraightSegment(topSeg, 0.16) || !_isStraightSegment(diagSeg, 0.16)) return false;
  const diagDrop = norm[norm.length - 1].y - corner.y;
  const diagBack = corner.x - norm[norm.length - 1].x;
  return diagDrop > 0.58 && diagBack > 0.16;
}

function _combinedBBox(ptsList) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let s = 0; s < ptsList.length; s++) {
    const pts = ptsList[s];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, maxX, minY, maxY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

function _buildDigit4TwoStroke(bbox) {
  const x0 = bbox.minX;
  const y0 = bbox.minY;
  const w = Math.max(8, bbox.w || (bbox.maxX - bbox.minX));
  const h = Math.max(12, bbox.h || (bbox.maxY - bbox.minY));
  const stemX = x0 + w * 0.70;
  const barY = y0 + h * 0.66;
  const lStroke = buildCornerPolyline([
    { x: x0 + w * 0.44, y: y0 + h * 0.04 },
    { x: x0 + w * 0.08, y: barY },
    { x: x0 + w * 0.96, y: barY }
  ], 5);
  const stemStroke = buildCornerPolyline([
    { x: stemX, y: y0 + h * 0.04 },
    { x: stemX, y: y0 + h * 0.98 }
  ], 5);
  return { primary: lStroke, secondary: stemStroke };
}

function _buildDigit5TwoStroke(bbox) {
  const x0 = bbox.minX;
  const y0 = bbox.minY;
  const w = Math.max(8, bbox.w || (bbox.maxX - bbox.minX));
  const h = Math.max(12, bbox.h || (bbox.maxY - bbox.minY));
  const body = _evalUnitCurve(
    _buildPolylineUnit([
      [0.20, 0.04],
      [0.15, 0.45],
      ..._buildArcPts(0.48, 0.70, 0.40, 0.28, Math.PI * -0.68, Math.PI * 0.85, 18)
    ]),
    x0, y0, w, h
  );
  const topBar = buildCornerPolyline([
    { x: x0 + w * 0.16, y: y0 + h * 0.04 },
    { x: x0 + w * 0.90, y: y0 + h * 0.04 }
  ], 5);
  return { primary: body, secondary: topBar };
}

function _buildDigit7TwoStroke(bbox) {
  const x0 = bbox.minX;
  const y0 = bbox.minY;
  const w = Math.max(8, bbox.w || (bbox.maxX - bbox.minX));
  const h = Math.max(12, bbox.h || (bbox.maxY - bbox.minY));
  const base = buildCornerPolyline([
    { x: x0 + w * 0.08, y: y0 + h * 0.05 },
    { x: x0 + w * 0.92, y: y0 + h * 0.05 },
    { x: x0 + w * 0.34, y: y0 + h * 0.97 }
  ], 5);
  const cross = buildCornerPolyline([
    { x: x0 + w * 0.28, y: y0 + h * 0.50 },
    { x: x0 + w * 0.80, y: y0 + h * 0.50 }
  ], 5);
  return { primary: base, secondary: cross };
}

/**
 * Costruisce la geometria vettoriale canonica pulita per una cifra (`digit_0..digit_9`
 * o variante 2-tratti) nel riquadro `bbox`.
 */
export function buildCanonicalDigitGeometry(digitId, bbox) {
  if (!bbox || !Number.isFinite(bbox.minX) || !Number.isFinite(bbox.minY)) return null;
  const x0 = bbox.minX;
  const y0 = bbox.minY;
  const w = Math.max(6, bbox.w || (bbox.maxX - bbox.minX) || 12);
  const h = Math.max(10, bbox.h || (bbox.maxY - bbox.minY) || 20);

  if (digitId === 'digit_4_2stroke') {
    const g = _buildDigit4TwoStroke({ minX: x0, minY: y0, w, h });
    return { points: g.primary, extraHeads: [{ points: g.secondary }] };
  }
  if (digitId === 'digit_5_2stroke') {
    const g = _buildDigit5TwoStroke({ minX: x0, minY: y0, w, h });
    return { points: g.primary, extraHeads: [{ points: g.secondary }] };
  }
  if (digitId === 'digit_7_2stroke') {
    const g = _buildDigit7TwoStroke({ minX: x0, minY: y0, w, h });
    return { points: g.primary, extraHeads: [{ points: g.secondary }] };
  }

  const unit = CANONICAL_UNITS[digitId];
  if (!unit) return null;

  if (digitId === 'digit_1') {
    return {
      points: buildCornerPolyline([
        { x: x0 + w * 0.20, y: y0 + h * 0.28 },
        { x: x0 + w * 0.54, y: y0 + h * 0.02 },
        { x: x0 + w * 0.54, y: y0 + h * 0.98 }
      ], 5),
      extraHeads: []
    };
  }
  if (digitId === 'digit_4') {
    return {
      points: buildCornerPolyline([
        { x: x0 + w * 0.68, y: y0 + h * 0.98 },
        { x: x0 + w * 0.68, y: y0 + h * 0.04 },
        { x: x0 + w * 0.06, y: y0 + h * 0.68 },
        { x: x0 + w * 0.95, y: y0 + h * 0.68 }
      ], 5),
      extraHeads: []
    };
  }
  if (digitId === 'digit_7') {
    return {
      points: buildCornerPolyline([
        { x: x0 + w * 0.08, y: y0 + h * 0.05 },
        { x: x0 + w * 0.92, y: y0 + h * 0.05 },
        { x: x0 + w * 0.34, y: y0 + h * 0.97 }
      ], 5),
      extraHeads: []
    };
  }

  return {
    points: _evalUnitCurve(unit, x0, y0, w, h),
    extraHeads: []
  };
}

/**
 * Riconosce cifre a 2 tratti (`4`, `5`, `7` barrato) combinando lo stroke corrente
 * con il candidato precedente vicino.
 */
export function recognizeNumberMultiStroke(rawPts, candidates = [], opts = {}) {
  if (!Array.isArray(rawPts) || rawPts.length < 3 || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  const physScale = resolveRecognitionPhysScale(opts);
  const needScale = Math.abs(physScale - 1.0) >= 1e-4;
  const pts = needScale ? scalePointsToRecognitionSpace(rawPts, physScale) : rawPts;
  const skip = _skipSetFromOpts(opts);
  const newM = computeMetrics(pts);
  if (newM.diag < 10) return null;

  const startIdx = Math.max(0, candidates.length - 4);
  for (let i = candidates.length - 1; i >= startIdx; i--) {
    const rawPrev = candidates[i]?.points;
    if (!Array.isArray(rawPrev) || rawPrev.length < 3) continue;
    const prevPts = needScale ? scalePointsToRecognitionSpace(rawPrev, physScale) : rawPrev;
    const prevM = computeMetrics(prevPts);
    if (prevM.diag < 10) continue;

    // Vicinanza spaziale tra i due tratti
    const pad = Math.max(16, Math.max(newM.diag, prevM.diag) * 0.45);
    const overlaps =
      newM.maxX >= prevM.minX - pad &&
      newM.minX <= prevM.maxX + pad &&
      newM.maxY >= prevM.minY - pad &&
      newM.minY <= prevM.maxY + pad;
    if (!overlaps) continue;

    // --- 7 barrato (2 tratti): 7 base + trattino orizzontale centrale ---
    if (!_isSkipped(skip, 'digit_7') && !_isSkipped(skip, 'digit_7_2stroke')) {
      const checkSevenBar = (basePts, baseM, barPts, barM, baseIsPrev) => {
        if (!_isSevenBaseStroke(basePts, 1.0) || !_isHorizontalBar(barPts, 10, 1.0)) return null;
        const relBarY = (barM.cy - baseM.minY) / Math.max(1e-4, baseM.h);
        if (relBarY < 0.28 || relBarY > 0.78) return null;
        if (barM.w > baseM.w * 1.15 || barM.w < baseM.w * 0.28) return null;
        const relBarCx = (barM.cx - baseM.minX) / Math.max(1e-4, baseM.w);
        if (relBarCx < 0.16 || relBarCx > 0.90) return null;

        const bbox = _combinedBBox([basePts, barPts]);
        const g = _buildDigit7TwoStroke(bbox);
        const primary = needScale ? unscalePointsFromRecognitionSpace(g.primary, physScale) : g.primary;
        const secondary = needScale ? unscalePointsFromRecognitionSpace(g.secondary, physScale) : g.secondary;
        return {
          id: 'digit_7_2stroke',
          label: 'Numero: 7',
          icon: '7',
          points: baseIsPrev ? secondary : primary,
          updates: [{ strokeIndex: i, points: baseIsPrev ? primary : secondary }]
        };
      };
      const m7 = checkSevenBar(prevPts, prevM, pts, newM, true);
      if (m7) return m7;
    }

    // --- 4 (2 tratti): L angolata + asta verticale ---
    if (!_isSkipped(skip, 'digit_4') && !_isSkipped(skip, 'digit_4_2stroke')) {
      const checkFour = (lPts, lM, stemPts, stemM, lIsPrev) => {
        if (!_isFourLStroke(lPts, 1.0) || !_isVerticalStem(stemPts, 18, 1.0)) return null;
        const bbox = _combinedBBox([lPts, stemPts]);
        const relStemX = (stemM.cx - bbox.minX) / Math.max(1e-4, bbox.w);
        if (relStemX < 0.34 || relStemX > 0.94) return null;
        if (stemM.h < bbox.h * 0.60) return null;
        const lBarY = lM.maxY;
        if (lBarY < stemM.minY + stemM.h * 0.25 || lBarY > stemM.maxY + 8) return null;
        // L'asta deve attraversare o toccare il tratto orizzontale della L
        if (stemM.minX > lM.maxX + 10 || stemM.maxX < lM.minX + lM.w * 0.28) return null;

        const g = _buildDigit4TwoStroke(bbox);
        const primary = needScale ? unscalePointsFromRecognitionSpace(g.primary, physScale) : g.primary;
        const secondary = needScale ? unscalePointsFromRecognitionSpace(g.secondary, physScale) : g.secondary;
        return {
          id: 'digit_4_2stroke',
          label: 'Numero: 4',
          icon: '4',
          points: lIsPrev ? secondary : primary,
          updates: [{ strokeIndex: i, points: lIsPrev ? primary : secondary }]
        };
      };
      const m4a = checkFour(prevPts, prevM, pts, newM, true);
      if (m4a) return m4a;
      const m4b = checkFour(pts, newM, prevPts, prevM, false);
      if (m4b) return m4b;
    }

    // --- 5 (2 tratti): asta+pancia + trattino superiore ---
    if (!_isSkipped(skip, 'digit_5') && !_isSkipped(skip, 'digit_5_2stroke')) {
      const checkFive = (bodyPts, bodyM, barPts, barM, bodyIsPrev) => {
        if (!_isFiveBodyStroke(bodyPts, 1.0) || !_isHorizontalBar(barPts, 10, 1.0)) return null;
        const bbox = _combinedBBox([bodyPts, barPts]);
        const relBarY = (barM.cy - bbox.minY) / Math.max(1e-4, bbox.h);
        if (relBarY > 0.26) return null;
        if (barM.w < bodyM.w * 0.35 || barM.w > bodyM.w * 1.45) return null;
        // Il trattino deve partire vicino alla cima del corpo e andare verso destra
        if (barM.minX > bodyM.minX + bodyM.w * 0.55 || barM.maxX < bodyM.minX + bodyM.w * 0.55) return null;

        const g = _buildDigit5TwoStroke(bbox);
        const primary = needScale ? unscalePointsFromRecognitionSpace(g.primary, physScale) : g.primary;
        const secondary = needScale ? unscalePointsFromRecognitionSpace(g.secondary, physScale) : g.secondary;
        return {
          id: 'digit_5_2stroke',
          label: 'Numero: 5',
          icon: '5',
          points: bodyIsPrev ? secondary : primary,
          updates: [{ strokeIndex: i, points: bodyIsPrev ? primary : secondary }]
        };
      };
      const m5a = checkFive(prevPts, prevM, pts, newM, true);
      if (m5a) return m5a;
      const m5b = checkFive(pts, newM, prevPts, prevM, false);
      if (m5b) return m5b;
    }
  }

  return null;
}

/**
 * Riconosce una cifra numerica `0–9` tracciata in un solo tratto.
 */
export function recognizeNumberSingleStroke(rawPts, opts = {}) {
  if (!Array.isArray(rawPts) || rawPts.length < 5) return null;

  const physScale = resolveRecognitionPhysScale(opts);
  const needScale = Math.abs(physScale - 1.0) >= 1e-4;
  const pts = needScale ? scalePointsToRecognitionSpace(rawPts, physScale) : rawPts;
  const m = computeMetrics(pts);
  if (m.h < 14 || m.diag < 16) return null;

  const skip = _skipSetFromOpts(opts);
  const aspectWH = m.w / Math.max(1e-4, m.h);
  // Quasi tutte le cifre sono più alte che larghe (escluso il `1` sottile o cifre compatte)
  if (aspectWH > 1.55) return null;

  const norm = _normalizeUnitXY(pts, SAMPLES);
  const start = norm[0];
  const end = norm[SAMPLES - 1];
  const endDistUnit = Math.hypot(end.x - start.x, end.y - start.y);
  const endDistDiag = Math.hypot(rawPts[rawPts.length - 1].x - rawPts[0].x, rawPts[rawPts.length - 1].y - rawPts[0].y) /
    Math.max(1e-4, computeMetrics(rawPts).diag);
  const { absSum: absTurn } = _totalSignedAndAbsTurn(norm);
  const cross = _countSelfIntersections(norm, 5);
  const isClosed = endDistUnit <= 0.36 || endDistDiag <= 0.30;

  let best = null;
  const consider = (id, score, maxAllowed) => {
    if (_isSkipped(skip, id) || score > maxAllowed) return;
    if (!best || score < best.score) {
      best = { id, score };
    }
  };

  // --- 0: ovale chiuso senza auto-intersezioni interne ---
  if (aspectWH >= 0.24 && aspectWH <= 1.18 && isClosed && absTurn >= 4.0 && absTurn <= 9.2 && cross.count === 0) {
    const rimErr = _ellipseRimError(norm);
    if (rimErr <= 0.28) {
      const score = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_0) * 0.72 + rimErr * 0.28;
      consider('digit_0', score, 0.24);
    }
  }

  // --- 8: figura a 8 chiusa con incrocio o strozzatura centrale ---
  if (aspectWH >= 0.26 && aspectWH <= 1.15 && endDistUnit <= 0.48 && absTurn >= 5.8) {
    const hasMidCross = cross.count >= 1 && cross.first.y >= 0.22 && cross.first.y <= 0.78;
    const score8 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_8);
    const polyScore8 = _symmetricPolylineRms(norm, MATCH_TEMPLATES.digit_8[0], 2);
    if (hasMidCross && Math.min(score8, polyScore8 * 1.15) <= 0.26) {
      consider('digit_8', score8 * 0.85, 0.25);
    } else if (score8 <= 0.21 && _ellipseRimError(norm) > 0.20) {
      consider('digit_8', score8, 0.21);
    }
  }

  // --- 1: naso diagonale + asta verticale (gancio non lineare) ---
  if (opts.allowStraightOne && aspectWH <= 0.28 && Math.abs(end.y - start.y) >= 0.72 && _isStraightSegment(norm, 0.10)) {
    consider('digit_1', 0.16, 0.22);
  }
  if (aspectWH >= 0.14 && aspectWH <= 0.88 && !isClosed) {
    let peakIdx = -1;
    let peakY = Infinity;
    for (let i = 2; i < SAMPLES - 8; i++) {
      if (norm[i].y < peakY) {
        peakY = norm[i].y;
        peakIdx = i;
      }
    }
    if (peakIdx >= 3 && peakIdx <= Math.floor(SAMPLES * 0.55) && peakY <= 0.18 && start.y >= 0.16 && start.y <= 0.62 && end.y >= 0.78) {
      const nose = norm.slice(0, peakIdx + 1);
      const stemEndIdx = Math.max(peakIdx + 4, SAMPLES - 1);
      const stem = norm.slice(peakIdx, stemEndIdx + 1);
      const noseDx = norm[peakIdx].x - start.x;
      const noseDy = start.y - norm[peakIdx].y;
      const stemDx = Math.abs(end.x - norm[peakIdx].x);
      if (noseDx >= 0.18 && noseDy >= 0.12 && stemDx <= 0.36 && _isStraightSegment(nose, 0.18) && _isStraightSegment(stem, 0.16)) {
        const s1 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_1);
        consider('digit_1', s1, 0.25);
      }
    }
  }

  // --- 2: arco alto + diagonale giù a sinistra + base orizzontale a destra ---
  if (aspectWH >= 0.32 && aspectWH <= 1.25 && start.y <= 0.45 && end.x >= 0.55 && end.y >= 0.72) {
    let blIdx = -1;
    let blScore = -Infinity;
    for (let i = Math.floor(SAMPLES * 0.45); i < SAMPLES - 3; i++) {
      const val = norm[i].y - norm[i].x * 0.85;
      if (val > blScore) {
        blScore = val;
        blIdx = i;
      }
    }
    if (blIdx > 0 && norm[blIdx].y >= 0.68 && norm[blIdx].x <= 0.48 && end.x - norm[blIdx].x >= 0.38) {
      const s2 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_2);
      consider('digit_2', s2, 0.24);
    }
  }

  // --- 3: due gobbe aperte a sinistra con rientranza centrale ---
  if (aspectWH >= 0.28 && aspectWH <= 1.15 && start.y <= 0.38 && end.y >= 0.62 && end.x <= 0.78 && !isClosed) {
    let topMaxX = -Infinity;
    let botMaxX = -Infinity;
    let midMinX = Infinity;
    for (let i = 0; i < SAMPLES; i++) {
      const p = norm[i];
      if (p.y < 0.40 && p.x > topMaxX) topMaxX = p.x;
      if (p.y > 0.60 && p.x > botMaxX) botMaxX = p.x;
      if (i > 6 && i < SAMPLES - 6 && p.y >= 0.30 && p.y <= 0.70 && p.x < midMinX) {
        midMinX = p.x;
      }
    }
    // A compact 3 can have a shallow waist after resampling. Only in a
    // dimension field, also accept a close fit to the existing 3 templates.
    if (opts.dimensionInput) {
      consider('digit_3', _bestTemplateScore(norm, MATCH_TEMPLATES.digit_3), 0.095);
    }
    if (topMaxX - midMinX >= 0.22 && botMaxX - midMinX >= 0.22) {
      const s3 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_3);
      consider('digit_3', s3, 0.24);
    }
  }

  // --- 4 a 1 tratto (triangolare / continuo) ---
  if (aspectWH >= 0.38 && aspectWH <= 1.32 && !isClosed) {
    const s4 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_4);
    if (s4 <= 0.20) {
      consider('digit_4', s4, 0.20);
    }
  }

  // --- 5 a 1 tratto ---
  if (aspectWH >= 0.32 && aspectWH <= 1.25 && start.y <= 0.26 && start.x >= 0.45 && end.y >= 0.62 && end.x <= 0.64 && !isClosed) {
    let maxRightBot = -Infinity;
    let minLeftMid = Infinity;
    for (let i = 6; i < SAMPLES - 4; i++) {
      const p = norm[i];
      if (p.y >= 0.48 && p.x > maxRightBot) maxRightBot = p.x;
      if (p.y >= 0.25 && p.y <= 0.62 && p.x < minLeftMid) minLeftMid = p.x;
    }
    if (maxRightBot >= 0.72 && minLeftMid <= 0.35) {
      const s5 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_5);
      consider('digit_5', s5, 0.23);
    }
  }

  // --- 6: discendente da alto a sinistra verso occhiello chiuso in basso ---
  if (aspectWH >= 0.28 && aspectWH <= 1.15 && start.y <= 0.32 && end.y >= 0.36 && end.y <= 0.90) {
    const tailPts = norm.slice(Math.floor(SAMPLES * 0.42));
    let tailMinY = Infinity;
    let tailMaxY = -Infinity;
    let tailSumY = 0;
    for (let i = 0; i < tailPts.length; i++) {
      const y = tailPts[i].y;
      if (y < tailMinY) tailMinY = y;
      if (y > tailMaxY) tailMaxY = y;
      tailSumY += y;
    }
    const tailMeanY = tailSumY / Math.max(1, tailPts.length);
    if (tailMeanY >= 0.56 && tailMaxY >= 0.85 && tailMinY <= 0.62) {
      const s6 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_6);
      consider('digit_6', s6, 0.24);
    }
  }

  // --- 7: barra superiore orizzontale + diagonale giù a sinistra ---
  if (aspectWH >= 0.30 && aspectWH <= 1.35 && !isClosed && _isSevenBaseStroke(pts, 1.0)) {
    const s7 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_7);
    consider('digit_7', s7, 0.24);
  }

  // --- 9: occhiello superiore chiuso/semi-chiuso + asta destra verso il basso ---
  if (aspectWH >= 0.28 && aspectWH <= 1.15 && start.y <= 0.56 && end.y >= 0.78 && end.x >= 0.25 && !isClosed) {
    const headPts = norm.slice(0, Math.floor(SAMPLES * 0.68));
    let headMaxY = -Infinity;
    let headMinX = Infinity;
    for (let i = 0; i < headPts.length; i++) {
      if (headPts[i].y > headMaxY) headMaxY = headPts[i].y;
      if (headPts[i].x < headMinX) headMinX = headPts[i].x;
    }
    if (headMaxY <= 0.66 && headMinX <= 0.32) {
      const s9 = _bestTemplateScore(norm, MATCH_TEMPLATES.digit_9);
      consider('digit_9', s9, 0.24);
    }
  }

  if (!best) return null;
  const meta = DIGIT_META[best.id];
  const bbox = { minX: m.minX, minY: m.minY, maxX: m.maxX, maxY: m.maxY, w: m.w, h: m.h };
  const geom = buildCanonicalDigitGeometry(best.id, bbox);
  if (!geom || !geom.points || geom.points.length < 2) return null;

  const outPts = needScale ? unscalePointsFromRecognitionSpace(geom.points, physScale) : geom.points;
  return {
    id: best.id,
    symbol: meta.symbol,
    label: meta.label,
    icon: meta.symbol,
    score: best.score,
    points: outPts
  };
}
