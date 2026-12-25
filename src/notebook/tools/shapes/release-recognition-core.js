/**
 * @module notebook/tools/shapes/release-recognition-core
 *
 * Logica pura (zero DOM / zero store globale) per il riconoscimento forme/simboli
 * al rilascio della penna (eseguibile sia nel Web Worker dedicato sia su main thread).
 */

import { pointStride } from '../../../shared/persistence/point-format.js';
import { getRawStrokeBBox, bboxesOverlap } from '../../render/stroke-geometry.js';
import {
  resolveRecognitionPhysScale,
  scalePointsToRecognitionSpace,
  unscalePointsFromRecognitionSpace
} from './recognition-scale.js';
import {
  findArrowTipTarget,
  findThreeStrokeArrowTarget,
  findImplicationArrowTarget,
  buildImplicationArrowGeometry,
  analyzeSingleStrokeArrow,
  getVisibleStrokePoints
} from './arrow-recognition.js';
import {
  recognizeMathSymbolSingleStroke,
  recognizeMathMultiStroke,
  matchSummationOrUpperSigma,
  recognizeGreekSingleStroke,
  recognizeGreekMultiStroke
} from './math-greek-recognition.js';
import {
  applyAngleSnap,
  evaluateUltraStraightLineCandidate,
  buildStraightLinePoints,
  trimStationaryTail
} from './line-snap.js';
import { getDeviceProfile } from '../../platform/profiles/index.js';

export function buildOpenPolylineStrokePoints(vertices, step = 8, physScale = 1.0) {
  const safeScale = Math.max(0.25, physScale || 1.0);
  const inv = 1 / safeScale;
  const minLen = 6 * inv;
  const guardPx = 2 * inv;
  const stepPage = step * inv;
  const out = [];
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i];
    const b = vertices[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    out.push({ x: a.x, y: a.y, pressure: 0.5 });
    if (len > minLen) {
      const guardT = Math.min(0.15, guardPx / len);
      const midSteps = Math.max(1, Math.floor((len - 2 * guardPx) / stepPage));
      out.push({ x: a.x + dx * guardT, y: a.y + dy * guardT, pressure: 0.5 });
      for (let k = 1; k < midSteps; k++) {
        const t = guardT + (1 - 2 * guardT) * (k / midSteps);
        out.push({ x: a.x + dx * t, y: a.y + dy * t, pressure: 0.5 });
      }
      out.push({ x: a.x + dx * (1 - guardT), y: a.y + dy * (1 - guardT), pressure: 0.5 });
    }
  }
  const last = vertices[vertices.length - 1];
  out.push({ x: last.x, y: last.y, pressure: 0.5 });
  return out;
}

export function computeSymmetricArrowWingTips(tip, dirX, dirY, wingLen, halfAngleDeg = 28) {
  const halfAngle = halfAngleDeg * Math.PI / 180;
  const cosA = Math.cos(halfAngle);
  const sinA = Math.sin(halfAngle);
  const px = -dirY;
  const py = dirX;
  const w1 = {
    x: tip.x - dirX * wingLen * cosA + px * wingLen * sinA,
    y: tip.y - dirY * wingLen * cosA + py * wingLen * sinA
  };
  const w2 = {
    x: tip.x - dirX * wingLen * cosA - px * wingLen * sinA,
    y: tip.y - dirY * wingLen * cosA - py * wingLen * sinA
  };
  return { w1, w2 };
}

export function buildSymmetricArrowHeadPoints(tip, dirX, dirY, wingLen, halfAngleDeg = 28, physScale = 1.0) {
  const { w1, w2 } = computeSymmetricArrowWingTips(tip, dirX, dirY, wingLen, halfAngleDeg);
  return buildOpenPolylineStrokePoints([w1, tip, w2], 6, physScale);
}

function _computePointArrayBBox(pts) {
  if (!Array.isArray(pts) || pts.length === 0) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null;
}

function _cloneLightweightPoints(pts, includeTime = false) {
  if (!Array.isArray(pts)) return [];
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    out[i] = includeTime
      ? {
          x: p.x,
          y: p.y,
          pressure: p.pressure != null ? p.pressure : 0.5,
          timeStamp: p.timeStamp || 0
        }
      : { x: p.x, y: p.y };
  }
  return out;
}

/**
 * Raccoglie gli snapshot serializzabili degli stroke candidati sulla pagina:
 * - sempre gli ultimi 30 stroke (in ordine crescente, preservando gli indici relativi
 *   per riconoscitori multi-tratto a lookback fisso come `⇒`, 3-stroke, θ/φ/ψ/π/λ)
 * - più eventuali stroke più vecchi la cui bounding box interseca quella dello stroke corrente
 *   (estesa di ~72px fisici) per permettere l'aggancio della punta `>` anche su assi vecchi.
 */
export function buildReleaseCandidateSnapshots(strokePoints, existingStrokes, recogOpts = {}) {
  const candidates = [];
  const targetRefs = new Map();
  if (!Array.isArray(existingStrokes) || existingStrokes.length === 0) {
    return { candidates, targetRefs };
  }

  const physScale = resolveRecognitionPhysScale(recogOpts);
  const pad = 72 / Math.max(0.25, physScale);
  const strokeBox = _computePointArrayBBox(strokePoints);
  const len = existingStrokes.length;
  const tailStart = Math.max(0, len - 30);

  for (let i = 0; i < len; i++) {
    const s = existingStrokes[i];
    const inRecentTail = i >= tailStart;

    let include = inRecentTail;
    let vis = null;
    const packed = s?._deferredPoints;
    if (packed && !s._postSmoothCache) {
      // Shape recognition needs XY only, including the last 30 strokes even
      // when they are far off screen. Do not materialize their point objects.
      if (!include && (!strokeBox || packed.count < 2 ||
          !bboxesOverlap(getRawStrokeBBox(s), strokeBox, pad))) continue;
      const stride = pointStride(packed);
      const points = new Array(packed.count);
      for (let j = 0; j < points.length; j++) {
        points[j] = { x: packed.packed[j * stride], y: packed.packed[j * stride + 1] };
      }
      candidates.push({ origIndex: i, origLen: packed.count, postBaked: s.postBaked === true, points });
      targetRefs.set(i, s);
      continue;
    }
    if (!include && strokeBox && s && Array.isArray(s.points) && s.points.length >= 2) {
      vis = getVisibleStrokePoints(s);
      const box = _computePointArrayBBox(vis.points);
      if (box &&
          box.maxX >= strokeBox.minX - pad &&
          box.minX <= strokeBox.maxX + pad &&
          box.maxY >= strokeBox.minY - pad &&
          box.minY <= strokeBox.maxY + pad) {
        include = true;
      }
    }
    if (!include) continue;

    if (!vis) vis = getVisibleStrokePoints(s);
    const pts = Array.isArray(vis.points) ? _cloneLightweightPoints(vis.points, false) : [];
    const origLen = Array.isArray(s?.points) ? s.points.length : 0;
    candidates.push({
      origIndex: i,
      origLen,
      postBaked: !!vis.isPreSmoothed,
      points: pts
    });
    if (s) targetRefs.set(i, s);
  }

  return { candidates, targetRefs };
}

function _mapTargetUpdate(candidates, idx, points) {
  const cand = candidates[idx];
  if (!cand) return null;
  return {
    origIndex: cand.origIndex,
    origLen: cand.origLen,
    points
  };
}

/**
 * Esegue l'intera cascata di riconoscimento forme/simboli al rilascio.
 * Funzione pura, sicura per l'esecuzione in un Web Worker separato.
 */
export function runReleaseRecognitionCore({
  rawPoints,
  recogOpts = {},
  flags = {},
  candidates = []
} = {}) {
  const allowLines = flags.allowLines !== false;
  const allowArrow = !!flags.allowArrow;
  const allowMath = !!flags.allowMath;
  const allowGreek = !!flags.allowGreek;
  if (!allowLines && !allowArrow && !allowMath && !allowGreek) {
    return { matched: false };
  }
  if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
    return { matched: false };
  }

  const physScale = resolveRecognitionPhysScale(recogOpts);
  const needScale = Math.abs(physScale - 1.0) >= 1e-4;
  const rec = getDeviceProfile(recogOpts.platform || 'desktop').recognition;
  const trimRadius = rec.releaseTailTrimRadius || 5.5;
  const pts = typeof rec.cleanReleasePoints === 'function'
    ? rec.cleanReleasePoints(rawPoints, trimRadius, recogOpts)
    : (needScale
        ? unscalePointsFromRecognitionSpace(
            trimStationaryTail(scalePointsToRecognitionSpace(rawPoints, physScale), trimRadius),
            physScale
          )
        : trimStationaryTail(rawPoints, trimRadius));
  if (!Array.isArray(pts) || pts.length < 3) {
    return { matched: false };
  }

  const hasCandidates = Array.isArray(candidates) && candidates.length > 0;

  // 1. Simbolo "di conseguenza" (=> / ⇒): 2 linee parallele + punta >
  if ((allowArrow || allowMath) && hasCandidates && candidates.length >= 2) {
    const match = findImplicationArrowTarget(pts, candidates, recogOpts);
    if (match) {
      const geom = buildImplicationArrowGeometry(match, { snapAxis: allowLines, ...recogOpts });
      const updates = [];
      const uA = _mapTargetUpdate(candidates, match.barAIndex, buildOpenPolylineStrokePoints(geom.barAEndpoints, 4, physScale));
      const uB = _mapTargetUpdate(candidates, match.barBIndex, buildOpenPolylineStrokePoints(geom.barBEndpoints, 4, physScale));
      if (uA) updates.push(uA);
      if (uB) updates.push(uB);
      return {
        matched: true,
        kind: 'implication_arrow',
        toast: ['Forma: Di conseguenza (⇒)', '⇒'],
        strokePoints: buildSymmetricArrowHeadPoints(
          geom.tip,
          geom.dirX,
          geom.dirY,
          geom.wingLen,
          geom.halfAngleDeg,
          physScale
        ),
        updates
      };
    }
  }

  // 2. Freccia 2 tratti: punta a V disegnata sull'estremità di un'asta (dritta o curva)
  if (allowArrow && hasCandidates) {
    const match = findArrowTipTarget(pts, candidates, recogOpts);
    if (match) {
      const updates = [];
      const tail = match.target.tail;
      let finalEnd = { x: match.target.end.x, y: match.target.end.y };
      let dirX = match.target.dirX;
      let dirY = match.target.dirY;

      if (match.isStraight) {
        if (allowLines) {
          const snapped = applyAngleSnap(tail, finalEnd, null, false);
          finalEnd = { x: snapped.x, y: snapped.y };
        }
        const dx = finalEnd.x - tail.x;
        const dy = finalEnd.y - tail.y;
        const len = Math.hypot(dx, dy);
        if (len > 1) {
          dirX = dx / len;
          dirY = dy / len;
        }
        const upd = _mapTargetUpdate(
          candidates,
          match.shaftIndex,
          buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalEnd], 4, physScale)
        );
        if (upd) updates.push(upd);
      } else if (Array.isArray(match.target.smoothedPoints) && match.target.smoothedPoints.length >= 2) {
        const upd = _mapTargetUpdate(candidates, match.shaftIndex, match.target.smoothedPoints);
        if (upd) updates.push(upd);
      }

      return {
        matched: true,
        kind: 'arrow_2stroke',
        toast: ['Forma: Punta freccia', '➡️'],
        strokePoints: buildSymmetricArrowHeadPoints(finalEnd, dirX, dirY, match.wingLen, 28, physScale),
        updates
      };
    }
  }

  // 2b. Freccia 3 tratti: asta + due alette disegnate separatamente
  if (allowArrow && hasCandidates && candidates.length >= 2) {
    const match = findThreeStrokeArrowTarget(pts, candidates, recogOpts);
    if (match) {
      const updates = [];
      const tail = match.target.tail;
      let finalEnd = { x: match.target.end.x, y: match.target.end.y };
      let dirX = match.target.dirX;
      let dirY = match.target.dirY;

      if (match.isStraight) {
        if (allowLines) {
          const snapped = applyAngleSnap(tail, finalEnd, null, false);
          finalEnd = { x: snapped.x, y: snapped.y };
        }
        const dx = finalEnd.x - tail.x;
        const dy = finalEnd.y - tail.y;
        const len = Math.hypot(dx, dy);
        if (len > 1) {
          dirX = dx / len;
          dirY = dy / len;
        }
        const uShaft = _mapTargetUpdate(
          candidates,
          match.shaftIndex,
          buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalEnd], 4, physScale)
        );
        if (uShaft) updates.push(uShaft);
      } else if (Array.isArray(match.target.smoothedPoints) && match.target.smoothedPoints.length >= 2) {
        const uShaft = _mapTargetUpdate(candidates, match.shaftIndex, match.target.smoothedPoints);
        if (uShaft) updates.push(uShaft);
      }

      const { w1, w2 } = computeSymmetricArrowWingTips(finalEnd, dirX, dirY, match.wingLen);
      const uWing1 = _mapTargetUpdate(candidates, match.wing1Index, buildOpenPolylineStrokePoints([w1, finalEnd], 6, physScale));
      if (uWing1) updates.push(uWing1);

      return {
        matched: true,
        kind: 'arrow_3stroke',
        toast: ['Forma: Freccia', '➡️'],
        strokePoints: buildOpenPolylineStrokePoints([finalEnd, w2], 6, physScale),
        updates
      };
    }
  }

  // 3a. Simboli matematici multi-tratto (=, ≠, ≈)
  if (allowMath && hasCandidates) {
    const mathMulti = recognizeMathMultiStroke(pts, candidates, recogOpts);
    if (mathMulti) {
      const updates = [];
      if (Array.isArray(mathMulti.updates)) {
        for (const upd of mathMulti.updates) {
          if (!Array.isArray(upd?.points)) continue;
          const mapped = _mapTargetUpdate(candidates, upd.strokeIndex, upd.points);
          if (mapped) updates.push(mapped);
        }
      }
      return {
        matched: true,
        kind: mathMulti.id || 'math_multi',
        toast: [mathMulti.label, mathMulti.icon],
        strokePoints: mathMulti.points,
        updates
      };
    }
  }

  // 3b. Lettere greche multi-tratto (θ, φ, ψ, π, λ)
  if (allowGreek && hasCandidates) {
    const greekMulti = recognizeGreekMultiStroke(pts, candidates, recogOpts);
    if (greekMulti) {
      const updates = [];
      if (Array.isArray(greekMulti.updates)) {
        for (const upd of greekMulti.updates) {
          if (!Array.isArray(upd?.points)) continue;
          const mapped = _mapTargetUpdate(candidates, upd.strokeIndex, upd.points);
          if (mapped) updates.push(mapped);
        }
      }
      return {
        matched: true,
        kind: greekMulti.id || 'greek_multi',
        toast: [greekMulti.label, greekMulti.icon],
        strokePoints: greekMulti.points,
        updates
      };
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY);
  const bboxDiagPhys = bboxDiag * physScale;

  // 4. Freccia 1 tratto continuo (asta dritta o curva + 2 alette alla fine)
  if (allowArrow && pts.length >= 7 && bboxDiagPhys >= 30) {
    const match = analyzeSingleStrokeArrow(pts, recogOpts);
    if (match) {
      const { tail, rawTip, isStraight, dirX, dirY, smoothedShaft, minAlong, avgSide } = match;
      const rawWingLen = Math.hypot(minAlong, avgSide);
      const minWing = 10 / physScale;
      const maxWing = 48 / physScale;

      if (isStraight) {
        let finalTip = { x: rawTip.x, y: rawTip.y };
        if (allowLines) {
          const snapped = applyAngleSnap(tail, rawTip, null, false);
          finalTip = { x: snapped.x, y: snapped.y };
        }
        const finalDx = finalTip.x - tail.x;
        const finalDy = finalTip.y - tail.y;
        const finalLen = Math.hypot(finalDx, finalDy);
        if (finalLen * physScale >= 35) {
          const fux = finalDx / finalLen;
          const fuy = finalDy / finalLen;
          const wingLen = Math.max(minWing, Math.min(maxWing, finalLen * 0.42, rawWingLen * 0.95));
          return {
            matched: true,
            kind: 'arrow_1stroke',
            toast: ['Forma: Freccia', '➡️'],
            strokePoints: buildOpenPolylineStrokePoints([{ x: tail.x, y: tail.y }, finalTip], 4, physScale),
            extraHeads: [{
              points: buildSymmetricArrowHeadPoints(finalTip, fux, fuy, wingLen, 28, physScale)
            }]
          };
        }
      } else if (Array.isArray(smoothedShaft) && smoothedShaft.length >= 2) {
        const finalTip = smoothedShaft[smoothedShaft.length - 1];
        const wingLen = Math.max(minWing, Math.min(maxWing, rawWingLen * 0.95));
        return {
          matched: true,
          kind: 'arrow_1stroke_curved',
          toast: ['Forma: Freccia', '➡️'],
          strokePoints: smoothedShaft,
          extraHeads: [{
            points: buildSymmetricArrowHeadPoints(finalTip, dirX, dirY, wingLen, 28, physScale)
          }]
        };
      }
    }
  }

  // 5. Simboli matematici a 1 tratto: (), [], {}, ∑, ∫
  //    Eseguito prima dello snap a linea retta per evitare che su iPad/Android
  //    la pulizia spigoli tagli i serifs delle parentesi quadre `[ ]` o le curve di `∫`.
  if (allowMath && pts.length >= 6 && bboxDiagPhys >= 15) {
    const mathMatch = recognizeMathSymbolSingleStroke(pts, recogOpts);
    if (mathMatch) {
      return {
        matched: true,
        kind: mathMatch.id || 'math_symbol',
        toast: [`Simbolo: ${mathMatch.label}`, mathMatch.icon],
        strokePoints: mathMatch.points
      };
    }
  }

  // 6. Linea dritta al rilascio
  const lineInputPts = typeof rec.cleanLinePoints === 'function' ? rawPoints : pts;
  if (allowLines) {
    const lineCand = evaluateUltraStraightLineCandidate(lineInputPts, recogOpts);
    if (lineCand) {
      return {
        matched: true,
        kind: 'line',
        toast: ['Linea agganciata', 'ruler'],
        strokePoints: buildStraightLinePoints(lineCand.start, lineCand.end, recogOpts)
      };
    }
  }

  const isCompactLoopedGreek = allowGreek && bboxDiagPhys >= 14 && pathLen >= bboxDiag * 1.85;
  if (pts.length < 5 || (bboxDiagPhys < 18 && !isCompactLoopedGreek)) {
    return { matched: false };
  }

  // 7. Lettere greche a 1 tratto (inclusa Σ maiuscola se math disattivato)
  if (allowGreek) {
    const upperSigma = !allowMath ? matchSummationOrUpperSigma(pts, recogOpts) : null;
    if (upperSigma) {
      return {
        matched: true,
        kind: 'greek_sigma_upper',
        toast: ['Lettera greca: Σ', 'Σ'],
        strokePoints: upperSigma.points
      };
    }
    const greekMatch = recognizeGreekSingleStroke(pts, recogOpts);
    if (greekMatch) {
      return {
        matched: true,
        kind: greekMatch.id || 'greek_letter',
        toast: [greekMatch.label, greekMatch.icon],
        strokePoints: greekMatch.points
      };
    }
  }

  return { matched: false };
}
