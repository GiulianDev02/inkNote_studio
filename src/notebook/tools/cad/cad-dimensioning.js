/**
 * @module notebook/tools/cad/cad-dimensioning
 *
 * Logica geometrica e di riconoscimento pura per la quotatura CAD
 * (zero DOM / zero state).
 *
 * Permette di:
 *   1. Identificare tratti di linea retta (`isStraightLineStroke`).
 *   2. Trovare la retta candidata più vicina a un'annotazione scritta vicino
 *      al punto medio e lungo la direzione della retta (`findCandidateLineForAnnotation`).
 *   3. Riconoscere una sequenza numerica (cifre singole `0–9`, varianti a 2 tratti
 *      `4`, `5`, `7` barrato, e separatore decimale `.`/`,`) ruotando prima i tratti
 *      di `-theta` così da funzionare su linee orizzontali, verticali o inclinate
 *      (`recognizeCadNumberSequence`).
 *   4. Ridimensionare la retta alla lunghezza target in pixel mantenendo ancorato
 *      l'estremo iniziale (`resizeLineStrokeToLength`).
 *   5. Calcolare la geometria delle linee di quota architettoniche con etichetta
 *      sempre diritta e centrata (`computeDimensionLineGeometry`).
 */

import { decimalMark } from '../shapes/decimal-mark.js';
import { readNumericGlyph } from '../shapes/numeric-glyph.js';
import { buildStraightLinePoints } from '../shapes/line-snap.js';
import {
  recognizeNumberMultiStroke,
  recognizeNumberSingleStroke
} from '../shapes/number-recognition.js';
import { getDisabledBuiltInSymbolIds, matchUserSymbolProfile } from '../shapes/user-symbol-profile.js';
import { resolveRecognitionPhysScale } from '../shapes/recognition-scale.js';
import { parseCadNumberInput } from './cad-scale.js';

export const CAD_DIM_MIN_LINE_PX = 18;
export const CAD_MIN_LENGTH_PX = 2;
export const CAD_DIM_MIN_ANNOT_DIAG_PX = 5;
export const CAD_DIM_MAX_ANNOT_DIM_PX = 120;
export const CAD_DIM_MAX_BASELINE_DIVERGENCE_DEG = 32;

/**
 * Riporta un angolo in radianti nell'intervallo leggibile `(-π/2, π/2]`
 * affinché testi e cifre allineati alla linea non risultino mai capovolti.
 * @param {number} rad
 * @returns {number}
 */
export function normalizeUprightAngle(rad) {
  if (!Number.isFinite(rad)) return 0;
  let a = rad % Math.PI;
  if (a > Math.PI / 2) a -= Math.PI;
  if (a <= -Math.PI / 2) a += Math.PI;
  return a;
}

/**
 * Calcola il bounding box grezzo di un tratto.
 * @param {{ points?: Array<{x:number,y:number}> } | null | undefined} stroke
 * @returns {{ minX:number, maxX:number, minY:number, maxY:number, w:number, h:number, cx:number, cy:number, diag:number } | null}
 */
export function computeStrokeBBox(stroke) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    count++;
  }
  if (count === 0) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w,
    h,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    diag: Math.hypot(w, h)
  };
}

/**
 * Calcola il bounding box combinato di un insieme di tratti.
 * @param {Array<{ points?: Array<{x:number,y:number}> }>} strokes
 * @returns {{ minX:number, maxX:number, minY:number, maxY:number, w:number, h:number, cx:number, cy:number, diag:number } | null}
 */
export function computeStrokesBBox(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let found = false;
  for (let i = 0; i < strokes.length; i++) {
    const b = computeStrokeBBox(strokes[i]);
    if (!b) continue;
    found = true;
    if (b.minX < minX) minX = b.minX;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!found) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w,
    h,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    diag: Math.hypot(w, h)
  };
}

/**
 * Verifica se un tratto rappresenta una linea retta aperta utilizzabile come segmento CAD.
 * Esclude automaticamente forme chiuse (rettangoli, triangoli, cerchi) e curve libere.
 * @param {object | null | undefined} stroke
 * @param {number} [minLenPx=CAD_DIM_MIN_LINE_PX]
 * @returns {boolean}
 */
export function isStraightLineStroke(stroke, minLenPx = CAD_DIM_MIN_LINE_PX) {
  if (!stroke || stroke.tool === 'highlighter') return false;
  if (stroke._deferredPoints && !stroke.isShape && stroke.shapeType !== 'line' &&
      stroke._deferredPoints.count !== 2) return false;
  const pts = stroke.points;
  if (!Array.isArray(pts) || pts.length < 2) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
    return false;
  }

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  if (chord < minLenPx) return false;

  // Se non è una shape esplicita né un segmento a 2 punti, evitiamo di scambiare tratti liberi lunghi per rette
  const explicitlyStraightCandidate = Boolean(
    stroke.isShape ||
    stroke.shapeType === 'line' ||
    pts.length === 2
  );
  if (!explicitlyStraightCandidate) return false;

  let pathLen = 0;
  let maxDev = 0;
  const invChord = 1 / chord;
  const nx = -dy * invChord;
  const ny = dx * invChord;
  const tolDev = Math.max(2.5, chord * 0.02);

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    if (!prev || !curr || !Number.isFinite(curr.x) || !Number.isFinite(curr.y)) continue;
    pathLen += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const dev = Math.abs((curr.x - a.x) * nx + (curr.y - a.y) * ny);
    if (dev > maxDev) maxDev = dev;
    if (maxDev > tolDev) return false;
  }

  if (pathLen <= 0) return false;
  const straightness = chord / pathLen;
  return straightness >= 0.985;
}

// Test in the same visual space as the digit recognizer. An actual label
// wins over an equally close segment, even after a manual dimension drag.
export function findCandidateLineForAnnotation(strokes, box, exclude = null, opts = {}) {
  if (!Array.isArray(strokes) || !box) return null;
  const scale = opts.physScale || 1;
  let best = null;
  let second = Infinity;
  function consider(stroke, a, b, label) {
    if (exclude?.has(stroke)) return;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    const along = ((box.cx - a.x) * dx + (box.cy - a.y) * dy) / len;
    const offset = ((box.cy - a.y) * dx - (box.cx - a.x) * dy) / len;
    const apex = Math.abs(along - len / 2) * scale;
    const normal = Math.abs(offset) * scale;
    const halfWidth = Math.max(68, Math.min(98, box.diag * scale * 1.85));
    const labelDist = label ? Math.abs((box.cx - label.labelX) * dy -
      (box.cy - label.labelY) * dx) / len * scale : Infinity;
    const nearLabel = labelDist < 46 && apex < halfWidth + 18;
    const nearCenter = normal <= 68 && apex <= halfWidth &&
      (len * scale < 110 || apex <= len * scale * 0.4);
    if (!nearLabel && !nearCenter) return;
    const score = Math.min(nearLabel ? labelDist : Infinity,
      nearCenter ? normal + 12 : Infinity) + apex * 0.4;
    if (best && best.score <= score) {
      second = Math.min(second, score);
      return;
    }
    second = best?.score ?? Infinity;
    const angleRad = Math.atan2(dy, dx);
    best = { stroke, angleRad, uprightAngleRad: normalizeUprightAngle(angleRad),
      t: along / len, score, lengthPx: len };
  }
  // Il livello contiene solo le quote esplicite. Il punto medio rimane
  // un bersaglio anche sulle linee prive di etichetta.
  const labels = opts.layouts?.length ? new Map(opts.layouts.map(l => [l.stroke, l.geom])) : null;
  for (const s of strokes) {
    if (!isStraightLineStroke(s, s?.isShape ? CAD_MIN_LENGTH_PX : CAD_DIM_MIN_LINE_PX)) continue;
    consider(s, s.points[0], s.points.at(-1), labels?.get(s));
  }
  return best && second - best.score >= 3 ? best : null;
}

// Once acquired, follow the baseline instead of repeating page-wide hit tests.
export function continuesCadInput(previous, next, angle, scale, height) {
  const dx = (next.cx - previous.cx) * scale;
  const dy = (next.cy - previous.cy) * scale;
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  const normal = dy * Math.cos(angle) - dx * Math.sin(angle);
  const h = Math.max(18, height, next.diag * scale * 0.75);
  // A descending comma can put its centre farther below the row. Only
  // widen the gate for a short forward step to or from a smaller mark.
  const tail = along > 0 && along < h * 0.9 &&
    (normal > 0 ? next : previous).diag * scale <= h * 0.95;
  return Math.abs(normal) <= h * (tail ? 1.1 : 0.78) && along >= -h * 0.72 && along <= h * 1.45;
}

export function continuesCadWriting(previous, next, angle, scale, height, anchor = previous) {
  function follows(direction) {
    if (continuesCadInput(previous, next, direction, scale, height)) return true;
    if (anchor === previous || next.diag * scale < height * 0.5) return false;
    // A low dot or a short crossbar should not become the next digit's baseline.
    const dx = (next.cx - anchor.cx) * scale, dy = (next.cy - anchor.cy) * scale;
    const along = dx * Math.cos(direction) + dy * Math.sin(direction);
    const normal = dy * Math.cos(direction) - dx * Math.sin(direction);
    return along > 0 && along <= height * 1.8 && Math.abs(normal) <= height * 0.4;
  }
  return follows(angle) || (angle !== 0 && follows(0)) ||
    (Math.abs(angle) >= Math.PI / 3 && follows(angle + Math.PI));
}

// Only when ordinary adjacency fails: allow a small transverse mark over
// earlier ink in the same pending amount. Classification stays in the worker.
export function continuesCadCrossbar(input, stroke, angle, scale, height) {
  const a = stroke.points[0], b = stroke.points.at(-1);
  if (!a || !b) return false;
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length * scale < 6 || length * scale > height * 0.75) return false;
  if (Math.abs(dy) > length * 0.4 &&
      Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle)) > length * 0.4) return false;
  const normal = p => ((p.y - a.y) * dx - (p.x - a.x) * dy) / length;
  if (stroke.points.some(p => Math.abs(normal(p)) > length * 0.25)) return false;
  return input.some(({ points }) => {
    let low = Infinity, high = -Infinity, crosses = false;
    let prev;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], d = normal(p);
      low = Math.min(low, d);
      high = Math.max(high, d);
      if (i && d !== prev && d * prev <= 0) {
        const q = points[i - 1], t = d / (d - prev);
        const along = ((p.x + t * (q.x - p.x) - a.x) * dx +
          (p.y + t * (q.y - p.y) - a.y) * dy) / (length * length);
        if (along > 0 && along < 1) crosses = true;
      }
      prev = d;
    }
    return crosses && Math.min(-low, high) * scale > height * 0.15;
  });
}

export function cadInputDelay(count, diag, height) {
  if (count === 1) return 900;
  return diag <= height * 0.6 ? 1500 : 700;
}

/**
 * Ruota un array di punti di `angleRad` attorno al centro `(cx, cy)`.
 * @param {Array<{x:number,y:number,pressure?:number}>} pts
 * @param {number} cx
 * @param {number} cy
 * @param {number} angleRad
 * @returns {Array<{x:number,y:number,pressure?:number}>}
 */
export function rotatePointsAround(pts, cx, cy, angleRad) {
  if (!Array.isArray(pts) || pts.length === 0) return [];
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dx = p.x - cx;
    const dy = p.y - cy;
    out[i] = {
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
      ...(p.pressure !== undefined ? { pressure: p.pressure } : {})
    };
  }
  return out;
}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[(values.length - 1) >> 1]) / 2;
}

function findMarks(items, main, preview) {
  const marks = [];
  const heights = main.map(it => it.box.h);
  const height = Math.max(median(heights), Math.max(...heights) * 0.85);
  const stems = main.filter(it => it.box.h >= height * 0.78);
  const rowBottom = median(stems.map(it => it.box.maxY));
  for (const item of items) {
    const b = item.box;
    if (b.h > height * (preview ? 1.05 : 0.94) || b.w > height * 0.44) continue;
    const peers = stems.filter(it => it !== item);
    if (!peers.length) continue;
    const left = peers.filter(it => it.box.cx < b.cx).at(-1)?.box;
    const right = peers.find(it => it.box.cx > b.cx)?.box;
    const bottom = left && right
      ? left.maxY + (right.maxY - left.maxY) * (b.cx - left.cx) / (right.cx - left.cx)
      : (left || right)?.maxY;
    let mark = decimalMark(b, item.points, height, bottom) ||
      decimalMark(b, item.points, height, rowBottom);
    // A longer, lower tail is a proposal only. Require a clear descent
    // starting near the local baseline, outside the neighbouring digits.
    if (preview && (!mark || mark === '?') && left && b.minX >= left.maxX &&
        (!right || b.maxX <= right.minX) && b.w <= height * 0.4 &&
        Math.abs(item.points[0].y - bottom) <= height * 0.38 &&
        item.points.at(-1).y - bottom >= height * 0.22 &&
        item.points.at(-1).y - bottom <= height * 1.06 &&
        item.points.at(-1).y - item.points[0].y >= b.h * 0.6 && b.h >= height * 0.1) {
      mark = 'tentative';
    }
    if (!mark || isCrossbar(item, main)) continue;
    // Keep an interior stem available to the multi-stroke digit decoder.
    if (main.some(it => it !== item && b.cx > it.box.minX && b.cx < it.box.maxX &&
        ((b.h > height * 0.48 && b.minY < it.box.maxY) ||
         (b.w >= height * 0.2 && b.cy < it.box.maxY - height * 0.18 &&
          b.cy > it.box.minY && b.minX >= it.box.minX && b.maxX <= it.box.maxX)))) continue;
    marks.push({ item, mark });
  }
  return marks;
}

// Coordinates in this section are already in recognition space. Keep time
// order inside one glyph (including late crossbars), spatial order between glyphs.
function readGlyph(group, options, userProfile, onTentative) {
  const ordered = group.slice().sort((a, b) => a.index - b.index);
  if (options.predictDigit) {
    if (ordered.length === 2) {
      // Neighbouring full-height digits must not become one neural guess.
      const [a, b] = ordered.map(it => it.box);
      if (Math.max(a.minX, b.minX) > Math.min(a.maxX, b.maxX) ||
          Math.max(a.minY, b.minY) > Math.min(a.maxY, b.maxY) + Math.max(a.h, b.h) * 0.28) return null;
    }
    return readNumericGlyph(ordered.map(it => it.points), {
      predictDigit: options.predictDigit, userProfile, decimal: options.decimal, onTentative
    });
  }
  // Reference path for offline comparisons without an injected classifier.
  const last = ordered.pop();
  const personal = userProfile && matchUserSymbolProfile(last.points, ordered, userProfile, {
    allowGreek: false, allowMath: false, allowNumbers: true, requiredStrokeCount: group.length,
    singleStrokeThreshold: 0.16, multiStrokeThreshold: 0.18, ambiguityMargin: 0.012
  });
  if (personal?.ambiguous) return null;
  if (personal) return personal.symbol;
  if (group.length === 2) {
    return recognizeNumberMultiStroke(last.points, ordered, options)?.icon;
  }
  if (group.length !== 1) return null;
  let points = last.points;
  // A fast, straight 1 can consist of just two samples. Interpolate only
  // for the shared digit recognizer, never mutate the original ink.
  if (points.length >= 2 && points.length < 5 && last.box.w < last.box.h * 0.25) {
    points = points.flatMap((p, i) => {
      const q = points[i + 1];
      if (!q) return [p];
      return [0, 0.25, 0.5, 0.75].map(t => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }));
    });
  }
  return recognizeNumberSingleStroke(points, options)?.symbol;
}

function digitOptions(profile) {
  return {
    allowStraightOne: true, dimensionInput: true,
    skipSymbolIds: getDisabledBuiltInSymbolIds(profile, {
      allowNumbers: true, allowGreek: false, allowMath: false
    })
  };
}

// A short crossbar can lie inside the separator band. Require an actual
// crossing of the middle of a stem. Leave it to readDigits for confirmation
// with its neighbour, so we never score a pair twice in one orientation.
function isCrossbar(bar, main) {
  const b = bar.box;
  if (b.w < 6 || b.h > b.w * 0.45) return false;
  return main.some(stem => {
    const box = stem.box;
    const y = (b.cy - box.minY) / box.h;
    if (y < 0.28 || y > 0.78 || b.cx < box.minX || b.cx > box.maxX) return false;
    for (let i = 1; i < stem.points.length; i++) {
      const p = stem.points[i - 1], q = stem.points[i];
      if (p.y === q.y || (p.y - b.cy) * (q.y - b.cy) > 0) continue;
      const x = p.x + (q.x - p.x) * (b.cy - p.y) / (q.y - p.y);
      if (x > b.minX && x < b.maxX) return true;
    }
    return false;
  });
}

// Try adjacent, overlapping groups of 1–3 strokes. A failed grouping must
// never silently discard a stroke or commit just the valid prefix.
function readDigits(items, height, profile, options) {
  const suffix = new Array(items.length + 1).fill(null);
  suffix[items.length] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    for (let n = Math.min(profile ? 3 : 2, items.length - i); n >= 1; n--) {
      if (!suffix[i + n]) continue;
      const group = items.slice(i, i + n);
      const box = n === 1 ? items[i].box : computeStrokesBBox(group);
      if (n > 1 && (box.w > height * 1.45 || group.some((it, k) =>
        k && it.box.minX > group[k - 1].box.maxX + height * 0.08))) continue;
      let tentative = false;
      const char = readGlyph(group, options, profile,
        options.preview && n === 1 ? () => { tentative = true; } : null);
      if (!char || !/^[0-9]$/.test(char)) continue;
      const tokens = [{ char, cx: box.cx, cy: box.cy, isDigit: true, tentative }, ...suffix[i + n]];
      if (tokens.some(t => t.tentative)) {
        suffix[i] ??= tokens;
        continue;
      }
      suffix[i] = tokens;
      break;
    }
  }
  return suffix[0];
}

export const CAD_MAX_INPUT_STROKES = 32;

export function recognizeCadNumberSequence(strokes, lineAngleRad = 0, opts = {}) {
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > CAD_MAX_INPUT_STROKES) return null;
  const targetAngleRad = opts.directed ? lineAngleRad : normalizeUprightAngle(lineAngleRad);
  const scale = opts.physScale ?? resolveRecognitionPhysScale({ scale: opts.recognitionScale });
  const origin = strokes[0]?.points?.[0];
  if (!origin || !Number.isFinite(scale) || scale <= 0) return null;
  const cos = Math.cos(targetAngleRad) * scale;
  const sin = Math.sin(targetAngleRad) * scale;
  const items = [];
  for (const stroke of strokes) {
    if (!Array.isArray(stroke?.points) || !stroke.points.length) return null;
    const points = [];
    for (const p of stroke.points) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) return null;
      const dx = p.x - origin.x, dy = p.y - origin.y;
      points.push({ x: dx * cos + dy * sin, y: dy * cos - dx * sin });
    }
    items.push({ points, index: items.length, box: computeStrokeBBox({ points }) });
  }
  const height = Math.max(...items.map(it => it.box.h));
  if (height < 12) return null;
  const main = items.filter(it => it.box.h >= height * 0.5).sort((a, b) => a.box.cx - b.box.cx);
  const options = digitOptions(opts.userProfile);
  options.predictDigit = opts.predictDigit;
  options.preview = opts.preview && !!opts.onTentative;
  const marks = findMarks(items, main, opts.preview);
  // A low mark between aligned stems must not turn into a bare integer
  // merely because an alternative rotation failed to separate it.
  if (marks.length && main.length >= 2 && opts.onDecimalRow) {
    const row = main.filter(it => !marks.some(m => m.item === it));
    const a = row[0]?.box, b = row.at(-1)?.box;
    if (row.length >= 2 && b.cx - a.cx > height * 0.55 &&
        Math.abs(b.cy - a.cy) <= (b.cx - a.cx) * 0.14 &&
        marks.some(({ item }) => item.box.cx > a.cx && row.every(({ box }) =>
          item.box.cx < box.minX || item.box.cx > box.maxX))) opts.onDecimalRow();
  }
  if (marks.length > 1 || marks[0]?.mark === '?') return null;
  const mark = marks[0]?.item;
  const separator = mark?.box;
  const stems = main.filter(it => it !== mark);
  if (separator && stems.length >= 2) {
    // When the line and the writing disagree, only relax the threshold
    // for the orientation consistent with the row of digits.
    const left = stems[0].box;
    const right = stems.at(-1).box;
    options.decimal = left.cx < separator.cx && right.cx > separator.cx &&
      Math.abs(right.cy - left.cy) <= (right.cx - left.cx) * 0.1;
  }
  const digits = items.filter(it => it !== mark).sort((a, b) => a.box.cx - b.box.cx);
  const tokens = readDigits(digits, height, opts.userProfile, options);
  if (!tokens?.length) return null;
  const digitTokens = tokens.slice().sort((a, b) => a.cx - b.cx);

  // Controllo coerenza baseline: per 2+ cifre la pendenza relativa non deve superare ~32°
  if (digitTokens.length >= 2) {
    const first = digitTokens[0];
    const last = digitTokens[digitTokens.length - 1];
    // A second row, or two overlaid values, must never be joined as one number.
    for (let i = 1; i < digitTokens.length; i++) {
      const prev = digitTokens[i - 1], next = digitTokens[i];
      if (next.cx - prev.cx < height * 0.1 || Math.abs(next.cy - prev.cy) > height * 0.6) return null;
    }
    const spanX = last.cx - first.cx;
    if (spanX > 6) {
      const slopeDeg = Math.abs(Math.atan2(last.cy - first.cy, spanX) * 180 / Math.PI);
      if (slopeDeg > CAD_DIM_MAX_BASELINE_DIVERGENCE_DEG) {
        return null;
      }
    }
  }

  // The editor can show the pending fraction without ever submitting a prefix.
  if (separator && separator.cx > digitTokens.at(-1).cx) {
    if (!digitTokens.some(t => t.tentative)) {
      opts.onPendingFraction?.(digitTokens.map(t => t.char).join('') + ',');
    }
    return null;
  }

  // Eventuali punti/virgole validi solo se cadono tra due cifre (es. `4,50` o `3.5`)
  if (separator) {
    if (separator.cx <= digitTokens[0].cx || separator.cx >= digitTokens.at(-1).cx) return null;
    tokens.push({ char: ',', cx: separator.cx, cy: separator.cy, isDigit: false });
  }

  tokens.sort((a, b) => a.cx - b.cx);
  const text = tokens.map(t => t.char).join('');
  const value = parseCadNumberInput(text);
  if (!Number.isFinite(value) || value <= 0) return null;

  const uncertain = digitTokens.filter(t => t.tentative).length + Number(marks[0]?.mark === 'tentative');
  if (uncertain) {
    // Do not stack guesses or turn overlapping parts of one glyph into
    // extra digits just because a weak single-stroke reading is available.
    if (uncertain === 1 && digitTokens.every((t, i) => !i ||
        t.cx - digitTokens[i - 1].cx >= height * 0.3)) opts.onTentative?.(text);
    return null;
  }
  return {
    text,
    value,
    glyphCount: digitTokens.length,
    targetAngleRad
  };
}

// Il worker prova orientamenti distinti sullo stesso input. La direzione
// di scrittura è orientata: su una verticale si può scrivere dal basso.
export function recognizeCadWriting(strokes, lineAngleRad = 0, opts = {}) {
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > CAD_MAX_INPUT_STROKES) return null;
  const boxes = strokes.map(computeStrokeBBox);
  if (boxes.some(box => !box)) return null;
  const size = Math.max(...boxes.map(box => box.diag));
  const main = boxes.filter(box => box.diag >= size * 0.55);
  const a = main[0], b = main.at(-1);
  const line = normalizeUprightAngle(lineAngleRad);
  const angles = [];
  function add(angle) {
    if (!angles.some(x => Math.cos(x - angle) > 0.99996)) angles.push(angle);
  }
  add(0);
  add(line);
  if (Math.abs(line) >= Math.PI / 3) add(line + Math.PI);
  if (a && b && Math.hypot(b.cx - a.cx, b.cy - a.cy) > size * 0.55) {
    const baseline = Math.atan2(b.cy - a.cy, b.cx - a.cx);
    if (angles.some(angle => Math.cos(angle - baseline) >= 0.82)) add(baseline);
  }
  const matches = new Map();
  const fractions = new Set();
  const tentative = new Set();
  const onTentative = text => tentative.add(text);
  let decimalRow = false;
  const onDecimalRow = () => { decimalRow = true; };
  const onPendingFraction = opts.preview ? text => fractions.add(text) : null;
  function attempt(angle, allowTentative = true) {
    const result = recognizeCadNumberSequence(strokes, angle, {
      ...opts, directed: true, onPendingFraction, onDecimalRow,
      onTentative: allowTentative ? onTentative : null
    });
    if (result && !matches.has(result.text)) matches.set(result.text, result);
  }
  for (const angle of angles) attempt(angle);
  // Due cifre strette possono falsare la stima dai centri. Solo in caso
  // di mancata lettura si provano due piccoli scarti attorno all'asse.
  if (!matches.size && main.length >= 2 && Math.abs(line) > 0.08) {
    attempt(line - Math.PI / 24, false);
    attempt(line + Math.PI / 24, false);
  }
  // Cifre dritte ma distribuite lungo una diagonale: raddrizza soltanto
  // la disposizione dei centri, conservando i tratti usati in calibrazione.
  if ((!matches.size || (opts.predictDigit && ![...matches.values()].some(r => r.targetAngleRad === 0))) &&
      main.length >= 2 && Math.abs(line) >= Math.PI / 8) {
    const direction = (b.cx - a.cx) * Math.cos(line) + (b.cy - a.cy) * Math.sin(line);
    const angle = direction < 0 ? line + Math.PI : line;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    // Trasla insieme i due tratti sovrapposti di una cifra riconosciuta.
    // Ruotare i centri separatamente può spostare la barra del 5 o del 7.
    const centers = boxes.slice();
    const scale = opts.physScale ?? resolveRecognitionPhysScale({ scale: opts.recognitionScale });
    const options = digitOptions(opts.userProfile);
    options.predictDigit = opts.predictDigit;
    for (let i = 1; i < boxes.length; i++) {
      const prev = boxes[i - 1], next = boxes[i];
      if (Math.min(prev.diag, next.diag) < size * 0.2 ||
          Math.max(prev.minX, next.minX) > Math.min(prev.maxX, next.maxX) ||
          Math.max(prev.minY, next.minY) > Math.min(prev.maxY, next.maxY) + size * 0.08) continue;
      const pair = [i - 1, i].map(index => ({ index, box: boxes[index], points: strokes[index].points.map(
        p => ({ x: p.x * scale, y: p.y * scale })) }));
      if (!readGlyph(pair, options, opts.userProfile)) continue;
      centers[i - 1] = centers[i] = computeStrokesBBox([strokes[i - 1], strokes[i]]);
      i++;
    }
    const aligned = strokes.map(({ points }, i) => {
      const { cx, cy } = centers[i];
      const dx = cx - a.cx, dy = cy - a.cy;
      const x = dx * cos + dy * sin, y = dy * cos - dx * sin;
      return { points: points.map(p => ({ x: x + p.x - cx, y: y + p.y - cy })) };
    });
    const upright = recognizeCadNumberSequence(aligned, 0, { ...opts, onPendingFraction, onDecimalRow, onTentative });
    if (upright && !matches.has(upright.text)) matches.set(upright.text, upright);
  }
  if (decimalRow) {
    for (const text of matches.keys()) if (!text.includes(',')) matches.delete(text);
    for (const text of tentative) if (!text.includes(',')) tentative.delete(text);
  }
  if (!matches.size && fractions.size === 1) return { partial: fractions.values().next().value };
  if (!matches.size) return tentative.size ? { alternatives: [...tentative] } : null;
  if (matches.size > 1) return { alternatives: [...matches.keys()] };
  return matches.values().next().value;
}

/**
 * Ridimensiona una linea retta alla lunghezza target in pixel mantenendo ancorato
 * l'estremo iniziale (`anchor: 'start'`). Restituisce i vecchi e nuovi punti più
 * il bounding box sporco combinato per invalidare tile/cache.
 * @param {{ points: Array<{x:number,y:number,pressure?:number}> }} stroke
 * @param {number} targetLengthPx
 * @param {{ anchor?: 'start'|'center' }} [opts]
 * @returns {{
 *   oldPoints: Array,
 *   newPoints: Array,
 *   oldLengthPx: number,
 *   newLengthPx: number,
 *   dirtyBBox: { minX:number, maxX:number, minY:number, maxY:number }
 * } | null}
 */
export function resizeLineStrokeToLength(stroke, targetLengthPx, opts = {}) {
  if (!isStraightLineStroke(stroke, CAD_MIN_LENGTH_PX)) return null;
  if (!Number.isFinite(targetLengthPx) || targetLengthPx <= 0) return null;

  const oldPoints = stroke.points;
  const a = oldPoints[0];
  const b = oldPoints[oldPoints.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const oldLengthPx = Math.hypot(dx, dy);
  if (oldLengthPx < CAD_MIN_LENGTH_PX) return null;

  const ux = dx / oldLengthPx;
  const uy = dy / oldLengthPx;

  let startPt;
  let endPt;
  if (opts.anchor === 'center') {
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const half = targetLengthPx / 2;
    startPt = { x: midX - ux * half, y: midY - uy * half };
    endPt = { x: midX + ux * half, y: midY + uy * half };
  } else {
    startPt = { x: a.x, y: a.y };
    endPt = { x: a.x + ux * targetLengthPx, y: a.y + uy * targetLengthPx };
  }

  const newPoints = buildStraightLinePoints(startPt, endPt);
  const pad = Math.max(24, (Number(stroke.size) || 3) * 2.5 + 16);
  const dirtyBBox = {
    minX: Math.min(a.x, b.x, startPt.x, endPt.x) - pad,
    maxX: Math.max(a.x, b.x, startPt.x, endPt.x) + pad,
    minY: Math.min(a.y, b.y, startPt.y, endPt.y) - pad,
    maxY: Math.max(a.y, b.y, startPt.y, endPt.y) + pad
  };

  return {
    oldPoints,
    newPoints,
    oldLengthPx,
    newLengthPx: targetLengthPx,
    dirtyBBox
  };
}

export const CAD_DIM_BASE_OFFSET = 22;
export const CAD_DIM_STEP_OFFSET = 22;
export const CAD_DIM_MIN_OFFSET = 10;
export const CAD_DIM_MAX_OFFSET = 320;
const CAD_DIM_MAX_AUTO_LEVEL = 5;

/**
 * Normalizza un offset manuale di quota (`cadDimOffset`).
 * Restituisce `null` se assente o non valido (modalità automatica).
 * @param {unknown} raw
 * @returns {number | null}
 */
export function normalizeCadDimOffset(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.max(-CAD_DIM_MAX_OFFSET, Math.min(CAD_DIM_MAX_OFFSET, n));
  if (Math.abs(clamped) < CAD_DIM_MIN_OFFSET) {
    return clamped < 0 ? -CAD_DIM_MIN_OFFSET : CAD_DIM_MIN_OFFSET;
  }
  return Math.round(clamped * 10) / 10;
}

/**
 * Calcola la geometria completa di una quota architettonica per un tratto di linea retta:
 * linee di richiamo perpendicolari, linea di quota parallela, tacche oblique a 45°
 * e posizione/angolo sempre diritto dell'etichetta.
 * Supporta offset sia positivi ("sopra/sinistra") sia negativi ("sotto/destra").
 * @param {object} stroke
 * @param {{ offset?: number, tickHalf?: number, extOverhang?: number, extGap?: number, isManual?: boolean, referenceFlipped?: boolean }} [opts]
 * @returns {object | null}
 */
export function computeDimensionLineGeometry(stroke, opts = {}) {
  if (!isStraightLineStroke(stroke, stroke?.isShape ? CAD_MIN_LENGTH_PX : 24)) return null;
  const pts = stroke.points;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthPx = Math.hypot(dx, dy);

  const rawAngle = Math.atan2(dy, dx);
  const uprightAngle = normalizeUprightAngle(rawAngle);
  // Direzione visiva da sinistra a destra (o alto -> basso se perfettamente verticale)
  const flipped = Math.abs(rawAngle - uprightAngle) > Math.PI / 2;
  const pA = flipped ? b : a;
  const pB = flipped ? a : b;

  const ux = (pB.x - pA.x) / lengthPx;
  const uy = (pB.y - pA.y) / lengthPx;
  // Normale verso "sopra" rispetto alla direzione leggibile della linea
  const nx = uy;
  const ny = -ux;

  const rawOffset = Number.isFinite(opts.offset) ? opts.offset : CAD_DIM_BASE_OFFSET;
  // L'etichetta torna diritta oltre la verticale, ma la quota segue lo stesso
  // lato fisico del segmento rispetto alla direzione iniziale del gesto.
  const reverse = typeof opts.referenceFlipped === 'boolean' && opts.referenceFlipped !== flipped;
  const offset = (rawOffset || CAD_DIM_BASE_OFFSET) * (reverse ? -1 : 1);
  const sign = offset >= 0 ? 1 : -1;
  const tickHalf = Number.isFinite(opts.tickHalf) ? opts.tickHalf : 4.5;
  const extOverhang = Number.isFinite(opts.extOverhang) ? opts.extOverhang : 5;
  const extGap = Number.isFinite(opts.extGap) ? opts.extGap : 4;

  const dimStart = { x: pA.x + nx * offset, y: pA.y + ny * offset };
  const dimEnd = { x: pB.x + nx * offset, y: pB.y + ny * offset };

  const extAStart = { x: pA.x + nx * (sign * extGap), y: pA.y + ny * (sign * extGap) };
  const extAEnd = { x: pA.x + nx * (offset + sign * extOverhang), y: pA.y + ny * (offset + sign * extOverhang) };
  const extBStart = { x: pB.x + nx * (sign * extGap), y: pB.y + ny * (sign * extGap) };
  const extBEnd = { x: pB.x + nx * (offset + sign * extOverhang), y: pB.y + ny * (offset + sign * extOverhang) };

  // Tacca architettonica a 45°: somma di tangente e normale
  const diag = Math.SQRT1_2;
  const tx = (ux + nx) * diag * tickHalf;
  const ty = (uy + ny) * diag * tickHalf;

  return {
    lengthPx,
    angleRad: uprightAngle,
    flipped,
    offset,
    signedOffset: offset,
    isManual: Boolean(opts.isManual),
    pA: { x: pA.x, y: pA.y },
    pB: { x: pB.x, y: pB.y },
    mid: { x: (pA.x + pB.x) / 2, y: (pA.y + pB.y) / 2 },
    ux,
    uy,
    nx,
    ny,
    dimStart,
    dimEnd,
    extAStart,
    extAEnd,
    extBStart,
    extBEnd,
    tickA1: { x: dimStart.x - tx, y: dimStart.y - ty },
    tickA2: { x: dimStart.x + tx, y: dimStart.y + ty },
    tickB1: { x: dimEnd.x - tx, y: dimEnd.y - ty },
    tickB2: { x: dimEnd.x + tx, y: dimEnd.y + ty },
    labelX: (dimStart.x + dimEnd.x) / 2,
    labelY: (dimStart.y + dimEnd.y) / 2,
    bbox: {
      minX: Math.min(pA.x, pB.x, extAEnd.x, extBEnd.x) - 36,
      maxX: Math.max(pA.x, pB.x, extAEnd.x, extBEnd.x) + 36,
      minY: Math.min(pA.y, pB.y, extAEnd.y, extBEnd.y) - 36,
      maxY: Math.max(pA.y, pB.y, extAEnd.y, extBEnd.y) + 36
    }
  };
}

function _pointToSegDist(px, py, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function _segmentsStrictlyIntersect(a1, a2, b1, b2, endpointPad = 3) {
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) <= 1e-6) {
    // Quasi paralleli: verifica sovrapposizione ravvicinata
    const d = Math.min(
      _pointToSegDist(a1.x, a1.y, b1, b2),
      _pointToSegDist(a2.x, a2.y, b1, b2),
      _pointToSegDist(b1.x, b1.y, a1, a2),
      _pointToSegDist(b2.x, b2.y, a1, a2)
    );
    return d < 5;
  }
  const rx = b1.x - a1.x;
  const ry = b1.y - a1.y;
  const t = (rx * d2y - ry * d2x) / denom;
  const u = (rx * d1y - ry * d1x) / denom;
  const l1 = Math.hypot(d1x, d1y);
  const l2 = Math.hypot(d2x, d2y);
  const eps1 = Math.min(0.15, endpointPad / Math.max(1, l1));
  const eps2 = Math.min(0.15, endpointPad / Math.max(1, l2));
  return t > eps1 && t < 1 - eps1 && u > eps2 && u < 1 - eps2;
}

function _getLabelOBB(cx, cy, ux, uy, nx, ny, halfW, halfH) {
  return { cx, cy, ux, uy, nx, ny, halfW, halfH };
}

function _obbOverlap(a, b) {
  const axes = [
    [a.ux, a.uy],
    [a.nx, a.ny],
    [b.ux, b.uy],
    [b.nx, b.ny]
  ];
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  for (let i = 0; i < axes.length; i++) {
    const ax = axes[i][0];
    const ay = axes[i][1];
    const projDist = Math.abs(dx * ax + dy * ay);
    const rA = a.halfW * Math.abs(a.ux * ax + a.uy * ay) + a.halfH * Math.abs(a.nx * ax + a.ny * ay);
    const rB = b.halfW * Math.abs(b.ux * ax + b.uy * ay) + b.halfH * Math.abs(b.nx * ax + b.ny * ay);
    if (projDist > rA + rB) return false;
  }
  return true;
}

function _segmentIntersectsOBB(p1, p2, obb) {
  // Trasforma p1 e p2 nello spazio locale dell'etichetta
  const rx1 = p1.x - obb.cx;
  const ry1 = p1.y - obb.cy;
  const rx2 = p2.x - obb.cx;
  const ry2 = p2.y - obb.cy;
  const x1 = rx1 * obb.ux + ry1 * obb.uy;
  const y1 = rx1 * obb.nx + ry1 * obb.ny;
  const x2 = rx2 * obb.ux + ry2 * obb.uy;
  const y2 = rx2 * obb.nx + ry2 * obb.ny;
  const minX = -obb.halfW;
  const maxX = obb.halfW;
  const minY = -obb.halfH;
  const maxY = obb.halfH;
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const checks = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1]
  ];
  for (let i = 0; i < 4; i++) {
    const p = checks[i][0];
    const q = checks[i][1];
    if (Math.abs(p) <= 1e-8) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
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

function _buildLineComponents(lineInfos) {
  const n = lineInfos.length;
  const parent = new Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const touchTol = 26;
  for (let i = 0; i < n; i++) {
    const li = lineInfos[i];
    for (let j = i + 1; j < n; j++) {
      const lj = lineInfos[j];
      const touches =
        _pointToSegDist(li.pA.x, li.pA.y, lj.pA, lj.pB) <= touchTol ||
        _pointToSegDist(li.pB.x, li.pB.y, lj.pA, lj.pB) <= touchTol ||
        _pointToSegDist(lj.pA.x, lj.pA.y, li.pA, li.pB) <= touchTol ||
        _pointToSegDist(lj.pB.x, lj.pB.y, li.pA, li.pB) <= touchTol;
      if (touches) union(i, j);
    }
  }
  const comps = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(i);
  }
  return { find, comps };
}

function _computeOutwardPreferredSide(idx, lineInfos, comps, find) {
  const self = lineInfos[idx];
  const compMembers = comps.get(find(idx)) || [idx];
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;

  if (compMembers.length >= 2) {
    for (let k = 0; k < compMembers.length; k++) {
      const mIdx = compMembers[k];
      if (mIdx === idx) continue;
      const other = lineInfos[mIdx];
      sumX += other.mid.x * other.lengthPx;
      sumY += other.mid.y * other.lengthPx;
      sumW += other.lengthPx;
    }
  } else {
    const radius = Math.max(120, self.lengthPx * 1.15);
    for (let j = 0; j < lineInfos.length; j++) {
      if (j === idx) continue;
      const other = lineInfos[j];
      if (Math.hypot(other.mid.x - self.mid.x, other.mid.y - self.mid.y) <= radius) {
        sumX += other.mid.x * other.lengthPx;
        sumY += other.mid.y * other.lengthPx;
        sumW += other.lengthPx;
      }
    }
  }

  if (sumW <= 1e-6) return 1;
  const cx = sumX / sumW;
  const cy = sumY / sumW;
  const dot = (cx - self.mid.x) * self.nx + (cy - self.mid.y) * self.ny;
  if (Math.abs(dot) < 4) return 1;
  // Posiziona la quota sul lato OPPOSTO al centroide del gruppo di linee vicine
  return dot > 0 ? -1 : 1;
}

/**
 * Calcola il layout non sovrapposto ed esterno di tutte le quote di una pagina.
 * Rispetta sempre gli eventuali offset manuali (`stroke.cadDimOffset`), che vengono
 * piazzati per primi e funzionano da ostacolo fisso per le quote automatiche.
 *
 * @param {Array<object>} strokes
 * @param {{
 *   pageWidth?: number,
 *   pageHeight?: number,
 *   selectedSet?: Set<object> | null,
 *   includeDimension?: (stroke: object) => boolean,
 *   labelHalfW?: number,
 *   labelHalfH?: number
 * }} [opts]
 * @returns {Array<{ stroke: object, strokeIndex: number, geom: object, isManual: boolean }>}
 */
export function resolvePageDimensionLayouts(strokes, opts = {}) {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  const pageWidth = Number.isFinite(opts.pageWidth) ? opts.pageWidth : 794;
  const pageHeight = Number.isFinite(opts.pageHeight) ? opts.pageHeight : 1123;
  const selectedSet = opts.selectedSet || null;
  const defaultHalfW = Number.isFinite(opts.labelHalfW) ? opts.labelHalfW : 24;
  const defaultHalfH = Number.isFinite(opts.labelHalfH) ? opts.labelHalfH : 9;

  const lineInfos = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s) continue;
    const base = computeDimensionLineGeometry(s, { offset: CAD_DIM_BASE_OFFSET });
    if (!base) continue;
    const manualOffset = normalizeCadDimOffset(s.cadDimOffset);
    lineInfos.push({
      stroke: s,
      strokeIndex: i,
      pA: base.pA,
      pB: base.pB,
      mid: base.mid,
      ux: base.ux,
      uy: base.uy,
      nx: base.nx,
      ny: base.ny,
      lengthPx: base.lengthPx,
      manualOffset,
      skipRender: Boolean(selectedSet && selectedSet.has(s))
    });
  }
  if (lineInfos.length === 0) return [];

  const { find, comps } = _buildLineComponents(lineInfos);
  const placed = []; // { stroke, strokeIndex, geom, isManual, labelOBB }

  const makeSlot = (info, offset, isManual) => {
    const geom = computeDimensionLineGeometry(info.stroke, { offset, isManual });
    if (!geom) return null;
    const labelOBB = _getLabelOBB(
      geom.labelX,
      geom.labelY,
      geom.ux,
      geom.uy,
      geom.nx,
      geom.ny,
      defaultHalfW + 3,
      defaultHalfH + 3
    );
    return { stroke: info.stroke, strokeIndex: info.strokeIndex, geom, isManual, labelOBB };
  };

  // 1) Quote manuali: posizione fissa scelta dall'utente
  const autoInfos = [];
  for (let i = 0; i < lineInfos.length; i++) {
    const info = lineInfos[i];
    // Keep unmeasured walls as obstacles and in the connected outline, but
    // don't reserve space for labels that won't be drawn.
    if (opts.includeDimension && !opts.includeDimension(info.stroke)) continue;
    if (info.manualOffset !== null) {
      const slot = makeSlot(info, info.manualOffset, true);
      if (slot) placed.push(slot);
    } else {
      autoInfos.push({ info, idx: i });
    }
  }

  // 2) Quote automatiche: prima i segmenti più corti (così i lunghi stanno più esterni)
  autoInfos.sort((a, b) => a.info.lengthPx - b.info.lengthPx);

  const scoreSlot = (slot, info, level) => {
    let score = level * 2;
    const g = slot.geom;

    // Penalità leggera se esce dai margini della pagina
    const margin = 12;
    if (
      g.labelX - defaultHalfW < margin ||
      g.labelX + defaultHalfW > pageWidth - margin ||
      g.labelY - defaultHalfH < margin ||
      g.labelY + defaultHalfH > pageHeight - margin
    ) {
      score += 35;
    }

    // Confronto con le altre quote già posizionate
    for (let k = 0; k < placed.length; k++) {
      const other = placed[k];
      if (_obbOverlap(slot.labelOBB, other.labelOBB)) {
        score += 120;
      }
      if (_segmentsStrictlyIntersect(g.dimStart, g.dimEnd, other.geom.dimStart, other.geom.dimEnd, 2)) {
        score += 45;
      }
      if (
        _segmentIntersectsOBB(g.dimStart, g.dimEnd, other.labelOBB) ||
        _segmentIntersectsOBB(other.geom.dimStart, other.geom.dimEnd, slot.labelOBB)
      ) {
        score += 75;
      }
    }

    // Confronto con tutte le altre linee geometriche sul foglio
    for (let j = 0; j < lineInfos.length; j++) {
      const otherLine = lineInfos[j];
      if (otherLine.stroke === info.stroke) continue;
      if (_segmentIntersectsOBB(otherLine.pA, otherLine.pB, slot.labelOBB)) {
        score += 95;
      }
      if (_segmentsStrictlyIntersect(g.dimStart, g.dimEnd, otherLine.pA, otherLine.pB, 4)) {
        score += 40;
      }
    }

    return score;
  };

  for (let i = 0; i < autoInfos.length; i++) {
    const { info, idx } = autoInfos[i];
    const preferredSide = _computeOutwardPreferredSide(idx, lineInfos, comps, find);
    const candidates = [];

    for (let level = 0; level < CAD_DIM_MAX_AUTO_LEVEL; level++) {
      const dist = CAD_DIM_BASE_OFFSET + level * CAD_DIM_STEP_OFFSET;
      candidates.push({ offset: preferredSide * dist, level, sidePenalty: 0 });
    }
    for (let level = 0; level < 3; level++) {
      const dist = CAD_DIM_BASE_OFFSET + level * CAD_DIM_STEP_OFFSET;
      candidates.push({ offset: -preferredSide * dist, level, sidePenalty: 18 });
    }

    let bestSlot = null;
    let bestScore = Infinity;
    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      const slot = makeSlot(info, cand.offset, false);
      if (!slot) continue;
      const sc = scoreSlot(slot, info, cand.level) + cand.sidePenalty;
      if (sc < bestScore) {
        bestScore = sc;
        bestSlot = slot;
        if (sc === 0) break;
      }
    }
    if (bestSlot) placed.push(bestSlot);
  }

  return placed
    .filter((p) => !(selectedSet && selectedSet.has(p.stroke)))
    .map(({ stroke, strokeIndex, geom, isManual }) => ({ stroke, strokeIndex, geom, isManual }));
}

/**
 * Hit-test su etichetta o linea di quota per permettere il trascinamento manuale col Lazo.
 * @param {Array<{ stroke: object, geom: object }>} layouts
 * @param {{ x:number, y:number }} point
 * @param {number} [hitRadius=12]
 * @returns {{ stroke: object, geom: object, distance: number } | null}
 */
export function hitTestDimensionLine(layouts, point, hitRadius = 12) {
  if (!Array.isArray(layouts) || layouts.length === 0 || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return null;
  }
  let best = null;
  for (let i = 0; i < layouts.length; i++) {
    const item = layouts[i];
    const g = item?.geom;
    if (!g) continue;

    // 1) Controlla area dell'etichetta (generosa per tocco/penna)
    const rx = point.x - g.labelX;
    const ry = point.y - g.labelY;
    const lx = rx * g.ux + ry * g.uy;
    const ly = rx * g.nx + ry * g.ny;
    const labelHit = Math.abs(lx) <= 32 && Math.abs(ly) <= 13;
    if (labelHit) {
      const dist = Math.hypot(rx, ry) * 0.5;
      if (!best || dist < best.distance) {
        best = { stroke: item.stroke, geom: g, distance: dist };
      }
      continue;
    }

    // 2) Controlla il segmento parallelo della linea di quota
    const segDist = _pointToSegDist(point.x, point.y, g.dimStart, g.dimEnd);
    if (segDist <= hitRadius && (!best || segDist < best.distance)) {
      best = { stroke: item.stroke, geom: g, distance: segDist };
    }
  }
  return best;
}

/**
 * Converte la posizione corrente del puntatore durante il drag nel nuovo
 * offset perpendicolare con segno rispetto alla linea target.
 * @param {{ pA:{x:number,y:number}, nx:number, ny:number }} geom
 * @param {{ x:number, y:number }} point
 * @returns {number}
 */
export function computeDraggedDimensionOffset(geom, point) {
  const rx = point.x - geom.pA.x;
  const ry = point.y - geom.pA.y;
  const raw = rx * geom.nx + ry * geom.ny;
  const clamped = Math.max(-CAD_DIM_MAX_OFFSET, Math.min(CAD_DIM_MAX_OFFSET, raw));
  if (Math.abs(clamped) < CAD_DIM_MIN_OFFSET) {
    return clamped < 0 ? -CAD_DIM_MIN_OFFSET : CAD_DIM_MIN_OFFSET;
  }
  return Math.round(clamped * 10) / 10;
}


// Cache only while the same stroke array is live. Ordinary ink additions
// leave the layout unchanged. Changes to line positions/offsets invalidate it.
const pageLayouts = new WeakMap();

export function cachedDimensionLayouts(strokes, pageWidth, pageHeight) {
  const prev = pageLayouts.get(strokes);
  if (prev && prev.pageWidth === pageWidth && prev.pageHeight === pageHeight) {
    let count = 0;
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (!Number.isFinite(s?.cadDimOffset) || !s.cadDimOffset ||
          !isStraightLineStroke(s, s.isShape ? CAD_MIN_LENGTH_PX : 24)) continue;
      const slot = prev.byIndex.get(i);
      if (slot?.stroke !== s || slot.offset !== normalizeCadDimOffset(s.cadDimOffset)) {
        count = -1;
        break;
      }
      const a = s.points[0], b = s.points.at(-1);
      if (a.x !== slot.ax || a.y !== slot.ay || b.x !== slot.bx || b.y !== slot.by) {
        count = -1;
        break;
      }
      count++;
    }
    if (count === prev.layouts.length) return prev.layouts;
  }
  // Una distanza esplicita, anche salvata da una vecchia versione,
  // identifica una quota. Nessuna scansione geometrica dei tratti ordinari.
  const layouts = [];
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    if (!Number.isFinite(stroke?.cadDimOffset) || !stroke.cadDimOffset) continue;
    const offset = normalizeCadDimOffset(stroke.cadDimOffset);
    const geom = computeDimensionLineGeometry(stroke, { offset, isManual: true });
    if (geom) layouts.push({ stroke, strokeIndex: i, geom, isManual: true });
  }
  const byIndex = new Map();
  for (const { stroke, strokeIndex } of layouts) {
    const a = stroke.points[0], b = stroke.points.at(-1);
    byIndex.set(strokeIndex, { stroke, ax: a.x, ay: a.y, bx: b.x, by: b.y,
      offset: normalizeCadDimOffset(stroke.cadDimOffset) });
  }
  pageLayouts.set(strokes, { layouts, byIndex, pageWidth, pageHeight });
  return layouts;
}
