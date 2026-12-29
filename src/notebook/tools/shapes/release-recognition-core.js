/**
 * @module notebook/tools/shapes/release-recognition-core
 *
 * Logica pura (zero DOM / zero store globale) per il riconoscimento forme/simboli
 * al rilascio della penna (eseguibile sia nel Web Worker dedicato sia su main thread).
 *
 * Architettura a cascata ottimizzata (v0.8.89):
 * 1. Pre-filtro spaziale sui candidati multi-tratto (evita scansioni inutili su tratti lontani).
 * 2. Bivio rapido di linearità (`stage: 'fast'` sul main thread):
 *    - Se il tratto è dritto: controlla prima i multi-tratto vicini compatibili (frecce 2/3,
 *      matematica multi-tratto inclusa `⇒`, greche multi-tratto) e poi la linea dritta
 *      (saltandola se ci sono simboli calibrati multi-tratto vicini da verificare sul worker).
 *    - Se il tratto NON è dritto: salta linea dritta e controlli solo-segmento, esegue
 *      frecce a 1 tratto / matematica curva / multi-tratto vicini.
 * 3. Passo pesante (`stage: 'heavy'` sul worker, solo se il passo veloce non ha fatto match):
 *    - Confronto lettere greche a 1 tratto / `Σ` (saltando quelle in modalità `replace`)
 *    - Confronto profilo calligrafico personale (29 simboli: 17 greci + 12 matematici).
 */

import { querySpatialIndicesForRect } from '../../ink-engine/spatial-index.js';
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
  matchesBracketContour,
  matchesJoinedBracket,
  recognizeMathMultiStroke,
  matchSummationOrUpperSigma,
  recognizeGreekSingleStroke,
  recognizeGreekMultiStroke,
  buildCanonicalSymbolGeometry
} from './math-greek-recognition.js';
import {
  recognizeNumberSingleStroke,
  recognizeNumberMultiStroke,
  buildCanonicalDigitGeometry
} from './number-recognition.js';
import {
  getDisabledBuiltInSymbolIds,
  hasActiveMultiStrokeCalibrated,
  matchUserSymbolProfile
} from './user-symbol-profile.js';
import { readNumericGlyph } from './numeric-glyph.js';
import { getRecognizedSymbolInfo } from './symbol-text-box.js';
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
 * Raccoglie gli snapshot serializzabili degli stroke candidati vicini sulla pagina.
 * Sul foglio seleziona fino a 30 tratti locali in ordine di disegno. Senza
 * pagina (analisi offline) conserva anche la coda originale.
 */
export function buildReleaseCandidateSnapshots(strokePoints, existingStrokes, recogOpts = {}, page = null) {
  const candidates = [];
  const targetRefs = new Map();
  if (!Array.isArray(existingStrokes) || existingStrokes.length === 0) {
    return { candidates, targetRefs };
  }

  if (recogOpts.numericOnly) {
    // At most the two last physical strokes can form one glyph. No traversal
    // of the page, no decompression and no copying of distant strokes.
    for (let i = Math.max(0, existingStrokes.length - 2); i < existingStrokes.length; i++) {
      const s = existingStrokes[i];
      if (!s || s.isShape || s._deferredPoints || !s.points?.length) continue;
      candidates.push({ origIndex: i, origLen: s.points.length, points: [] });
      targetRefs.set(i, s);
    }
    return { candidates, targetRefs };
  }
  const physScale = resolveRecognitionPhysScale(recogOpts);
  const pad = 72 / Math.max(0.25, physScale);
  const strokeBox = _computePointArrayBBox(strokePoints);
  const len = existingStrokes.length;
  const tailStart = Math.max(0, len - 30);

  const local = strokeBox && page?.strokes === existingStrokes;
  const indices = local && len > 30 ? querySpatialIndicesForRect(page, strokeBox, pad) : null;
  const count = indices ? indices.length : len;
  // Filter in reverse before copying points, including on packed pages.
  for (let j = count - 1; j >= 0; j--) {
    if (local && candidates.length === 30) break;
    const i = indices ? indices[j] : j;
    const s = existingStrokes[i];
    if (local && !bboxesOverlap(getRawStrokeBBox(s), strokeBox, pad)) continue;
    const inRecentTail = local || i >= tailStart;

    let include = inRecentTail;
    let vis = null;
    const packed = s?._deferredPoints;
    if (packed && !s._postSmoothCache) {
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

  candidates.reverse();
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

function _mapTargetRemoval(candidates, idx) {
  const cand = candidates[idx];
  if (!cand) return null;
  return {
    origIndex: cand.origIndex,
    origLen: cand.origLen
  };
}

function _hasNearbyCandidate(strokeBox, candidates, physScale) {
  if (!strokeBox || !Array.isArray(candidates) || candidates.length === 0) return false;
  const pad = 72 / Math.max(0.25, physScale);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const pts = candidates[i]?.points;
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const box = _computePointArrayBBox(pts);
    if (box &&
        box.maxX >= strokeBox.minX - pad &&
        box.minX <= strokeBox.maxX + pad &&
        box.maxY >= strokeBox.minY - pad &&
        box.minY <= strokeBox.maxY + pad) {
      return true;
    }
  }
  return false;
}

function _buildSkipSet(flags, userProfile) {
  const disabled = new Set();
  if (Array.isArray(flags.skipSymbolIds)) {
    for (let i = 0; i < flags.skipSymbolIds.length; i++) {
      disabled.add(flags.skipSymbolIds[i]);
    }
  }
  if (userProfile) {
    const fromProfile = getDisabledBuiltInSymbolIds(userProfile, {
      allowMath: !!flags.allowMath,
      allowGreek: !!flags.allowGreek,
      allowNumbers: !!flags.allowNumbers
    });
    for (const id of fromProfile) disabled.add(id);
  }
  return disabled;
}

/**
 * Controllo rapido di linearità usato per saltare controlli inutili nella cascata:
 * evita di eseguire riconoscitori di curve pesanti su semplici segmenti dritti.
 */
export function isStraightLineLikeFast(pts, { physScale = 1.0 } = {}) {
  if (!Array.isArray(pts) || pts.length < 4) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  if (chord * physScale < 16) return false;

  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  if (chord / Math.max(pathLen, 1e-4) < 0.985) return false;

  const invChord = 1 / chord;
  const maxPerp = Math.max(2.2 / Math.max(0.25, physScale), chord * 0.025);
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const perp = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) * invChord;
    if (perp > maxPerp) return false;
  }
  return true;
}

function hasMovingEnd(points, start, scale) {
  const a = points[start], b = points.at(-1);
  const distance = Math.hypot(b.x - a.x, b.y - a.y);
  if (distance * scale < 1.5) return false;
  let length = 0;
  for (let i = start + 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return distance >= length * 0.85;
}

function _buildUserProfileRecognitionResult(match, candidates) {
  const geom = match.category === 'number'
    ? buildCanonicalDigitGeometry(match.id, match.bbox)
    : buildCanonicalSymbolGeometry(match.id, match.bbox);
  if (!geom || !Array.isArray(geom.points) || geom.points.length < 2) return null;

  const updates = [];
  const removeTargets = [];
  const extraHeads = [];
  const matchedIndices = Array.isArray(match.matchedCandidateIndices) ? match.matchedCandidateIndices : [];
  const canonicalExtras = Array.isArray(geom.extraHeads) ? geom.extraHeads : [];

  const pairedCount = Math.min(matchedIndices.length, canonicalExtras.length);
  for (let i = 0; i < pairedCount; i++) {
    const upd = _mapTargetUpdate(candidates, matchedIndices[i], canonicalExtras[i].points);
    if (upd) updates.push(upd);
  }
  for (let i = pairedCount; i < matchedIndices.length; i++) {
    const rem = _mapTargetRemoval(candidates, matchedIndices[i]);
    if (rem) removeTargets.push(rem);
  }
  for (let i = pairedCount; i < canonicalExtras.length; i++) {
    extraHeads.push(canonicalExtras[i]);
  }

  return {
    matched: true,
    kind: match.id,
    source: 'user_profile',
    symbolText: match.symbol,
    symbolCategory: match.category,
    symbolBBox: match.bbox,
    toast: [
      match.category === 'greek'
        ? `Lettera greca: ${match.symbol}`
        : (match.category === 'number'
            ? `Numero: ${match.symbol}`
            : `Simbolo: ${match.label} (${match.symbol})`),
      match.symbol
    ],
    strokePoints: geom.points,
    updates,
    removeTargets,
    extraHeads
  };
}

function readNotebookDigit(points, candidates, userProfile, predictDigit, physScale, flags, onlyGroup) {
  if (!points || points.length < 2) return null;
  let box = _computePointArrayBBox(points);
  if (!box) return null;
  const paths = [points], indices = [];
  const options = { predictDigit, userProfile, physScale, mixed: flags.allowGreek || flags.allowMath };
  const make = symbol => {
    const result = _buildUserProfileRecognitionResult({
      id: 'digit_' + symbol, symbol, category: 'number', bbox: box, matchedCandidateIndices: indices
    }, candidates);
    if (result) result.source = userProfile?.symbols?.[result.kind]?.mode === 'replace' ? 'user_profile' : 'vector';
    return result;
  };
  // Only join recent overlapping strokes. Never use a previous stroke's
  // smoothed coordinates for a multi-stroke prediction.
  const first = box;
  for (let i = candidates.length - 1; i >= 0 && paths.length < 3; i--) {
    const previous = candidates[i].numericPoints;
    if (!previous || previous.length < 2) break;
    const b = _computePointArrayBBox(previous);
    if (!b || b.minX > box.maxX || box.minX > b.maxX ||
        b.minY > box.maxY || box.minY > b.maxY) break;
    box = { minX: Math.min(b.minX, box.minX), minY: Math.min(b.minY, box.minY),
      maxX: Math.max(b.maxX, box.maxX), maxY: Math.max(b.maxY, box.maxY) };
    if ((box.maxY - box.minY) * physScale < 12) break;
    paths.unshift(previous);
    indices.unshift(i);
    const digit = readNumericGlyph(paths, options);
    if (digit && (['4', '5', '7'].includes(digit) ||
        userProfile?.symbols?.['digit_' + digit]?.samples.some(s => s.strokeCount === paths.length))) {
      return make(digit);
    }
  }
  if (onlyGroup) return null;
  box = first;
  indices.length = 0;
  if ((box.maxY - box.minY) * physScale < 12 ||
      (flags.allowLines !== false && isStraightLineLikeFast(points, { physScale }))) return null;
  const digit = readNumericGlyph([points], options);
  return digit ? make(digit) : null;
}

function _withSymbolMeta(result) {
  if (!result || !result.matched || result.symbolText) return result;
  const info = getRecognizedSymbolInfo(result.kind);
  if (!info) return result;
  return {
    ...result,
    symbolText: info.symbol,
    symbolCategory: info.category
  };
}

/**
 * Esegue la cascata ottimizzata di riconoscimento forme/simboli al rilascio.
 * Funzione pura, sicura per l'esecuzione in un Web Worker separato.
 *
 * @param {Object} params
 * @param {'all'|'fast'|'heavy'} [params.stage='all']
 *   - `'fast'`: controlli rapidi sul main thread (frecce, matematica, multi-tratto vicini, retta)
 *   - `'heavy'`: controlli più pesanti sul worker (greche a 1 tratto, `Σ`, profilo calibrato utente)
 *   - `'all'`: cascata completa in un solo passaggio (default per test, fallback e worker singolo)
 */
export function runReleaseRecognitionCore({
  rawPoints,
  numericPoints = rawPoints,
  recogOpts = {},
  flags = {},
  candidates = [],
  userProfile = null,
  predictDigit = null,
  stage = 'all'
} = {}) {
  const allowLines = flags.allowLines !== false;
  const allowArrow = !!flags.allowArrow;
  const allowMath = !!flags.allowMath;
  const allowGreek = !!flags.allowGreek;
  const allowNumbers = !!flags.allowNumbers;
  const neuralNumbers = allowNumbers && !!(flags.neuralNumbers || predictDigit);
  const physScale = resolveRecognitionPhysScale(recogOpts);
  const readNumber = (partners = candidates, onlyGroup = false) => neuralNumbers && stage !== 'fast' && predictDigit &&
    readNotebookDigit(numericPoints, partners, userProfile, predictDigit, physScale, flags, onlyGroup);
  const hasCalibrated = Boolean(flags.hasCalibrated || userProfile);
  if (!allowLines && !allowArrow && !allowMath && !allowGreek && !allowNumbers && !hasCalibrated) {
    return { matched: false };
  }
  if (!Array.isArray(rawPoints) || rawPoints.length < 3 ||
      (neuralNumbers && !allowLines && !allowArrow && !allowGreek && !allowMath)) {
    return readNumber() || { matched: false };
  }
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
    return readNumber() || { matched: false };
  }

  const strokeBox = _computePointArrayBBox(pts);
  const bboxDiag = strokeBox ? Math.hypot(strokeBox.maxX - strokeBox.minX, strokeBox.maxY - strokeBox.minY) : 0;
  const bboxDiagPhys = bboxDiag * physScale;
  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }

  const skipSet = _buildSkipSet(flags, userProfile);
  const hasSkip = skipSet.size > 0;
  const subRecogOpts = hasSkip ? { ...recogOpts, skipSymbolIds: skipSet } : recogOpts;

  const hasCandidates = Array.isArray(candidates) && candidates.length > 0;
  const hasNearby = hasCandidates && _hasNearbyCandidate(strokeBox, candidates, physScale);
  const straightLike = isStraightLineLikeFast(pts, { physScale });

  // The main thread has flags only. In mixed cases defer single symbols
  // until the worker can compare profile and digit candidates in one pass.
  const preferDigits = Boolean(flags.cadEnabled && neuralNumbers);
  const coordinateMath = allowMath && (preferDigits || (flags.hasSymbolCalibration ?? hasCalibrated));
  const canBeMath = allowMath && !straightLike && pts.length >= 6 && bboxDiagPhys >= 15;
  // Desktop tail trimming also drops a short, deliberate final serif.
  // Keep the original end for isolated math when the tail kept moving.
  const mathPoints = canBeMath && !rec.cleanReleasePoints && pts.length < rawPoints.length &&
    hasMovingEnd(rawPoints, pts.length - 1, physScale) ? rawPoints : pts;
  const mathResult = match => _withSymbolMeta({
    matched: true, kind: match.id || 'math_symbol',
    toast: [`Simbolo: ${match.label}`, match.icon], strokePoints: match.points
  });

  const runFast = stage === 'all' || stage === 'fast';
  const runHeavy = stage === 'all' || stage === 'heavy';

  // --- FASE RAPIDA (frecce, matematica incl. `⇒`, greche multi-tratto vicine, linea dritta) ---
  if (runFast) {
    // 1. Simbolo "di conseguenza" (`⇒`): fa parte dei simboli matematici multi-tratto
    if (allowMath && hasNearby && candidates.length >= 2 && !skipSet.has('implication_arrow')) {
      const match = findImplicationArrowTarget(pts, candidates, recogOpts);
      if (match) {
        const geom = buildImplicationArrowGeometry(match, { snapAxis: allowLines, ...recogOpts });
        const updates = [];
        const uA = _mapTargetUpdate(candidates, match.barAIndex, buildOpenPolylineStrokePoints(geom.barAEndpoints, 4, physScale));
        const uB = _mapTargetUpdate(candidates, match.barBIndex, buildOpenPolylineStrokePoints(geom.barBEndpoints, 4, physScale));
        if (uA) updates.push(uA);
        if (uB) updates.push(uB);
        return _withSymbolMeta({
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
        });
      }
    }

    // 2. Freccia 2 tratti: punta a V su asta (solo se ci sono tratti vicini)
    if (allowArrow && hasNearby) {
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

    // 2b. Freccia 3 tratti: asta + due alette (solo se ci sono tratti vicini)
    if (allowArrow && hasNearby && candidates.length >= 2) {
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
    if (allowMath && hasNearby) {
      const mathMulti = recognizeMathMultiStroke(pts, candidates, subRecogOpts);
      if (mathMulti) {
        const updates = [];
        if (Array.isArray(mathMulti.updates)) {
          for (const upd of mathMulti.updates) {
            if (!Array.isArray(upd?.points)) continue;
            const mapped = _mapTargetUpdate(candidates, upd.strokeIndex, upd.points);
            if (mapped) updates.push(mapped);
          }
        }
        return _withSymbolMeta({
          matched: true,
          kind: mathMulti.id || 'math_multi',
          toast: [mathMulti.label, mathMulti.icon],
          strokePoints: mathMulti.points,
          updates
        });
      }
    }

    // 3b. Lettere greche multi-tratto (β, θ, φ, ψ, π, λ) — leggere (~0.02 ms), saltate se nessun tratto vicino
    if (allowGreek && hasNearby) {
      const greekMulti = recognizeGreekMultiStroke(pts, candidates, subRecogOpts);
      if (greekMulti) {
        const updates = [];
        if (Array.isArray(greekMulti.updates)) {
          for (const upd of greekMulti.updates) {
            if (!Array.isArray(upd?.points)) continue;
            const mapped = _mapTargetUpdate(candidates, upd.strokeIndex, upd.points);
            if (mapped) updates.push(mapped);
          }
        }
        return _withSymbolMeta({
          matched: true,
          kind: greekMulti.id || 'greek_multi',
          toast: [greekMulti.label, greekMulti.icon],
          strokePoints: greekMulti.points,
          updates
        });
      }
    }

    // Legacy reference for offline comparisons only. The app always sets neuralNumbers.
    if (allowNumbers && !neuralNumbers && hasNearby) {
      const numMulti = recognizeNumberMultiStroke(pts, candidates, subRecogOpts);
      if (numMulti) {
        const updates = [];
        if (Array.isArray(numMulti.updates)) {
          for (const upd of numMulti.updates) {
            if (!Array.isArray(upd?.points)) continue;
            const mapped = _mapTargetUpdate(candidates, upd.strokeIndex, upd.points);
            if (mapped) updates.push(mapped);
          }
        }
        return _withSymbolMeta({
          matched: true,
          kind: numMulti.id || 'digit_multi',
          toast: [numMulti.label, numMulti.icon],
          strokePoints: numMulti.points,
          updates
        });
      }
    }

    // 4. Freccia 1 tratto continuo (saltata se il tratto è chiaramente una retta semplice)
    if (!straightLike && allowArrow && pts.length >= 7 && bboxDiagPhys >= 30) {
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
    //    Eseguito prima della linea dritta per proteggere `[ ]` / `(` `)` piatte / `∫` quasi dritto.
    if (canBeMath && !coordinateMath) {
      const match = recognizeMathSymbolSingleStroke(mathPoints, subRecogOpts);
      if (match) return mathResult(match);
    }
    if (canBeMath && coordinateMath && stage === 'fast') return { matched: false };

    // 6. Linea dritta al rilascio (solo se non ci sono simboli calibrati multi-tratto vicini
    //    che potrebbero completarsi proprio con questo segmento dritto).
    const deferStraightForCalibratedMulti =
      stage === 'fast' &&
      hasNearby &&
      Boolean(flags.hasMultiStrokeCalibrated || (userProfile && hasActiveMultiStrokeCalibrated(userProfile, { allowMath, allowGreek, allowNumbers })));

    if (allowLines && !deferStraightForCalibratedMulti && !(neuralNumbers && flags.hasNumericPartner)) {
      const lineInputPts = typeof rec.cleanLinePoints === 'function' ? rawPoints : pts;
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
  }

  // --- FASE PESANTE (greche a 1 tratto + profilo calibrato personale) ---
  if (runHeavy) {
    // Resolve conflicts within a recognizer using its own distance scale.
    // Model probabilities and geometric errors are not directly comparable.
    const personal = userProfile && (allowMath || allowGreek || (allowNumbers && !neuralNumbers))
      ? matchUserSymbolProfile(pts, candidates, userProfile, {
          allowMath, allowGreek, allowNumbers: allowNumbers && !neuralNumbers,
          physScale, bracketPoints: mathPoints, ambiguityMargin: 0.012
        }) : null;
    const bracket = personal && /^(brace|paren|bracket)_/.test(personal.id);
    if (personal?.strokeCount > 1) {
      if (bracket && !matchesJoinedBracket(personal, candidates, pts, physScale)) return { matched: false };
      const res = _buildUserProfileRecognitionResult(personal, candidates);
      if (res) return res;
    }
    const math = canBeMath && coordinateMath ? recognizeMathSymbolSingleStroke(mathPoints, subRecogOpts) : null;
    if (preferDigits && !straightLike) {
      const digit = readNumber();
      if (digit) return digit;
    }
    if (personal?.ambiguous) return { matched: false };
    if (personal) {
      if (bracket && math?.id !== personal.id &&
          (!canBeMath || !matchesBracketContour(personal.id, mathPoints, physScale))) return { matched: false };
      if (math && math.id !== personal.id && personal.score > 0.085) {
        // A weak template match must not silently overwrite another plausible symbol.
        return { matched: false };
      }
      const res = _buildUserProfileRecognitionResult(personal, candidates);
      if (res) return res;
    }
    if (math) return mathResult(math);

    // Se in `stage: 'heavy'` la retta era stata rinviata per un calibrato multi-tratto ma
    // nessun calibrato ha fatto match, applichiamo ora la retta pulita.
    if (neuralNumbers && flags.hasNumericPartner && (!preferDigits || straightLike)) {
      const grouped = readNumber(candidates, true);
      if (grouped?.removeTargets?.length) return grouped;
    }
    if (allowLines && ((stage === 'heavy' && flags.deferStraightToHeavy) ||
        (stage === 'all' && neuralNumbers && flags.hasNumericPartner))) {
      const lineInputPts = typeof rec.cleanLinePoints === 'function' ? rawPoints : pts;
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

    // Numeri a 1 tratto (0–9): controllati prima delle greche se allowNumbers è attivo,
    // rispettando il bivio di linearità quando le linee dritte sono abilitate.
    if (allowNumbers && !neuralNumbers && (!straightLike || !allowLines) && pts.length >= 5 && bboxDiagPhys >= 16) {
      const numMatch = recognizeNumberSingleStroke(pts, {
        ...subRecogOpts,
        allowStraightOne: !allowLines
      });
      if (numMatch) {
        return _withSymbolMeta({
          matched: true,
          kind: numMatch.id,
          toast: [`Numero: ${numMatch.symbol}`, numMatch.icon],
          strokePoints: numMatch.points
        });
      }
    }

    // Bivio di linearità: nessuna lettera greca a 1 tratto è una semplice riga dritta.
    if (!straightLike && allowGreek) {
      const isCompactLoopedGreek = bboxDiagPhys >= 14 && pathLen >= bboxDiag * 1.85;
      if (pts.length >= 5 && (bboxDiagPhys >= 18 || isCompactLoopedGreek)) {
        const upperSigma = !allowMath && !skipSet.has('greek_sigma_upper')
          ? matchSummationOrUpperSigma(pts, { ...subRecogOpts, allowUpperSigma: true })
          : null;
        if (upperSigma) {
          return _withSymbolMeta({
            matched: true,
            kind: 'greek_sigma_upper',
            toast: ['Lettera greca: Σ', 'Σ'],
            strokePoints: upperSigma.points
          });
        }
        const greekMatch = recognizeGreekSingleStroke(pts, subRecogOpts);
        if (greekMatch) {
          return _withSymbolMeta({
            matched: true,
            kind: greekMatch.id || 'greek_letter',
            toast: [greekMatch.label, greekMatch.icon],
            strokePoints: greekMatch.points
          });
        }
      }
    }

    if (neuralNumbers && (!preferDigits || straightLike)) {
      const digit = readNumber([]);
      if (digit) return digit;
    }
  }

  return { matched: false };
}
