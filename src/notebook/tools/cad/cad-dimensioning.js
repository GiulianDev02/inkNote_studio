/**
 * @module notebook/tools/cad/cad-dimensioning
 *
 * Logica geometrica e di riconoscimento pura per la quotatura CAD automatica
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

import { buildStraightLinePoints } from '../shapes/line-snap.js';
import {
  recognizeNumberMultiStroke,
  recognizeNumberSingleStroke
} from '../shapes/number-recognition.js';
import { parseCadNumberInput } from './cad-scale.js';

export const CAD_DIM_MIN_LINE_PX = 18;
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

/**
 * Trova la linea retta candidata migliore vicino al punto medio di un'annotazione scritta.
 * @param {Array<object>} strokes
 * @param {{ minX:number, maxX:number, minY:number, maxY:number, w:number, h:number, cx:number, cy:number, diag:number }} annotBBox
 * @param {Set<object> | null} [excludeSet=null]
 * @returns {{
 *   stroke: object,
 *   startPt: {x:number,y:number},
 *   endPt: {x:number,y:number},
 *   lengthPx: number,
 *   angleRad: number,
 *   uprightAngleRad: number,
 *   dPerp: number,
 *   signedPerp: number,
 *   t: number,
 *   score: number
 * } | null}
 */
export function findCandidateLineForAnnotation(strokes, annotBBox, excludeSet = null) {
  if (!Array.isArray(strokes) || !annotBBox) return null;
  const maxAnnotDim = Math.max(annotBBox.w, annotBBox.h);
  let best = null;

  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!s || (excludeSet && excludeSet.has(s))) continue;
    if (!isStraightLineStroke(s, CAD_DIM_MIN_LINE_PX)) continue;

    const pts = s.points;
    const a = pts[0];
    const b = pts[pts.length - 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.hypot(dx, dy);
    if (L < CAD_DIM_MIN_LINE_PX) continue;

    // Evita che un'annotazione sproporzionata venga agganciata a un segmento minuscolo
    if (maxAnnotDim > Math.max(CAD_DIM_MAX_ANNOT_DIM_PX, L * 1.15)) continue;

    const ux = dx / L;
    const uy = dy / L;
    const nx = -uy;
    const ny = ux;

    const rx = annotBBox.cx - a.x;
    const ry = annotBBox.cy - a.y;
    const proj = rx * ux + ry * uy;
    const t = proj / L;
    if (t < 0.06 || t > 0.94) continue;

    const signedPerp = rx * nx + ry * ny;
    const dPerp = Math.abs(signedPerp);
    const maxPerp = Math.max(48, Math.min(88, L * 0.36));
    if (dPerp > maxPerp) continue;

    const score = dPerp + Math.abs(t - 0.5) * L * 0.45;
    if (!best || score < best.score) {
      const angleRad = Math.atan2(dy, dx);
      best = {
        stroke: s,
        startPt: { x: a.x, y: a.y },
        endPt: { x: b.x, y: b.y },
        lengthPx: L,
        angleRad,
        uprightAngleRad: normalizeUprightAngle(angleRad),
        dPerp,
        signedPerp,
        t,
        score
      };
    }
  }

  return best;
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

function _computeRawPtsBBox(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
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

function _isSmallDecimalSeparator(bbox, refHeight, refBottomY) {
  if (!bbox) return false;
  if (bbox.h > Math.max(18, refHeight * 0.48)) return false;
  if (bbox.w > Math.max(16, refHeight * 0.44)) return false;
  if (bbox.diag > Math.max(20, refHeight * 0.56)) return false;
  // Deve trovarsi nella fascia inferiore rispetto alle cifre
  if (Number.isFinite(refBottomY) && Number.isFinite(refHeight) && refHeight > 0) {
    if (bbox.cy < refBottomY - refHeight * 0.46) return false;
    if (bbox.cy > refBottomY + refHeight * 0.45) return false;
  }
  return true;
}

function _boxesCloseOrOverlapping(a, b, pad = 10) {
  return (
    a.maxX >= b.minX - pad &&
    a.minX <= b.maxX + pad &&
    a.maxY >= b.minY - pad &&
    a.minY <= b.maxY + pad
  );
}

/**
 * Riconosce una sequenza numerica manoscritta (es. `"5"`, `"12"`, `"4,50"`, `"3.25"`)
 * ruotando i tratti nel sistema di riferimento della linea target (`-uprightAngleRad`).
 *
 * Gestisce:
 * - Cifre singole `0–9` (incluso `1` verticale dritto).
 * - Cifre a 2 tratti (`4`, `5`, `7` barrato).
 * - Separatore decimale (virgola o punto nella parte bassa della riga).
 * - Scarto se la baseline multi-cifra diverge oltre ~32° dalla direzione della linea.
 *
 * @param {Array<{ points: Array<{x:number,y:number,pressure?:number}> }>} strokes
 * @param {number} [lineAngleRad=0]
 * @param {{ recognitionScale?: number }} [opts]
 * @returns {{ text: string, value: number, glyphCount: number, targetAngleRad: number } | null}
 */
export function recognizeCadNumberSequence(strokes, lineAngleRad = 0, opts = {}) {
  if (!Array.isArray(strokes) || strokes.length === 0) return null;
  const targetAngleRad = normalizeUprightAngle(lineAngleRad);

  // Calcola il centroide del gruppo per ruotare attorno al centro della scritta
  let sumX = 0;
  let sumY = 0;
  let totalPts = 0;
  for (let i = 0; i < strokes.length; i++) {
    const pts = strokes[i]?.points;
    if (!Array.isArray(pts)) continue;
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      sumX += p.x;
      sumY += p.y;
      totalPts++;
    }
  }
  if (totalPts < 2) return null;
  const cx = sumX / totalPts;
  const cy = sumY / totalPts;

  const recogScale = Number.isFinite(opts.recognitionScale) && opts.recognitionScale > 0
    ? opts.recognitionScale
    : 1.0;
  const recogOpts = { scale: recogScale, allowStraightOne: true };

  // Ruota ogni tratto in modo che la linea target risulti orizzontale
  const items = [];
  for (let i = 0; i < strokes.length; i++) {
    const rawPts = strokes[i]?.points;
    if (!Array.isArray(rawPts) || rawPts.length < 2) continue;
    const rotPts = rotatePointsAround(rawPts, cx, cy, -targetAngleRad);
    items.push({
      origIndex: i,
      points: rotPts,
      bbox: _computeRawPtsBBox(rotPts),
      used: false
    });
  }
  if (items.length === 0) return null;

  // Stima altezza di riferimento delle cifre principali
  const heights = items.map(it => it.bbox.h).filter(h => h >= 10).sort((a, b) => a - b);
  if (heights.length === 0) return null;
  const refHeight = heights[heights.length - 1];
  const mainItems = items.filter(it => it.bbox.h >= refHeight * 0.45);
  const refBottomY = mainItems.reduce((acc, it) => acc + it.bbox.maxY, 0) / Math.max(1, mainItems.length);

  // Separa possibili virgole/punti decimali dai tratti di cifra
  const dotCandidates = [];
  const strokeItems = [];
  for (const it of items) {
    if (_isSmallDecimalSeparator(it.bbox, refHeight, refBottomY)) {
      dotCandidates.push(it);
    } else {
      strokeItems.push(it);
    }
  }
  if (strokeItems.length === 0) return null;

  // Ordina i tratti da sinistra a destra nel sistema ruotato
  strokeItems.sort((a, b) => a.bbox.cx - b.bbox.cx);

  const tokens = [];

  // 1) Prima prova abbinamenti a 2 tratti (`4`, `5`, `7` barrato) su tratti vicini
  for (let i = 0; i < strokeItems.length; i++) {
    const a = strokeItems[i];
    if (a.used) continue;

    let paired = false;
    for (let j = i + 1; j < strokeItems.length; j++) {
      const b = strokeItems[j];
      if (b.used) continue;
      const pad = Math.max(12, Math.max(a.bbox.diag, b.bbox.diag) * 0.42);
      if (!_boxesCloseOrOverlapping(a.bbox, b.bbox, pad)) continue;

      const multi = recognizeNumberMultiStroke(
        b.points,
        [{ points: a.points }],
        recogOpts
      );
      if (multi && /^[0-9]$/.test(String(multi.icon || ''))) {
        a.used = true;
        b.used = true;
        tokens.push({
          char: String(multi.icon),
          cx: (a.bbox.cx + b.bbox.cx) / 2,
          cy: (a.bbox.cy + b.bbox.cy) / 2,
          isDigit: true
        });
        paired = true;
        break;
      }
    }
    if (paired) continue;

    // 2) Riconoscimento singola cifra (incluso `1` verticale dritto)
    const single = recognizeNumberSingleStroke(a.points, recogOpts);
    if (!single || !/^[0-9]$/.test(String(single.symbol || single.icon || ''))) {
      // Un tratto non riconosciuto invalida l'intera sequenza: evita conversioni sbagliate
      return null;
    }
    a.used = true;
    tokens.push({
      char: String(single.symbol || single.icon),
      cx: a.bbox.cx,
      cy: a.bbox.cy,
      isDigit: true
    });
  }

  // 3) Inserisci separatori decimali (massimo 1 valido tra le cifre)
  const digitTokens = tokens.filter(t => t.isDigit).sort((a, b) => a.cx - b.cx);
  if (digitTokens.length === 0) return null;

  // Controllo coerenza baseline: per 2+ cifre la pendenza relativa non deve superare ~32°
  if (digitTokens.length >= 2) {
    const first = digitTokens[0];
    const last = digitTokens[digitTokens.length - 1];
    const spanX = last.cx - first.cx;
    if (spanX > 6) {
      const slopeDeg = Math.abs(Math.atan2(last.cy - first.cy, spanX) * 180 / Math.PI);
      if (slopeDeg > CAD_DIM_MAX_BASELINE_DIVERGENCE_DEG) {
        return null;
      }
    }
  }

  // Eventuali punti/virgole validi solo se cadono tra due cifre (es. `4,50` o `3.5`)
  if (dotCandidates.length > 1) return null;
  if (dotCandidates.length === 1 && digitTokens.length >= 2) {
    const dot = dotCandidates[0];
    const minX = digitTokens[0].cx;
    const maxX = digitTokens[digitTokens.length - 1].cx;
    if (dot.bbox.cx > minX && dot.bbox.cx < maxX) {
      tokens.push({
        char: ',',
        cx: dot.bbox.cx,
        cy: dot.bbox.cy,
        isDigit: false
      });
    } else {
      return null;
    }
  } else if (dotCandidates.length === 1) {
    return null;
  }

  tokens.sort((a, b) => a.cx - b.cx);
  const text = tokens.map(t => t.char).join('');
  const value = parseCadNumberInput(text);
  if (!Number.isFinite(value) || value <= 0) return null;

  return {
    text,
    value,
    glyphCount: digitTokens.length,
    targetAngleRad
  };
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
  if (!isStraightLineStroke(stroke, 2)) return null;
  if (!Number.isFinite(targetLengthPx) || targetLengthPx <= 0) return null;

  const oldPoints = stroke.points;
  const a = oldPoints[0];
  const b = oldPoints[oldPoints.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const oldLengthPx = Math.hypot(dx, dy);
  if (oldLengthPx < 1) return null;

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
 * @param {{ offset?: number, tickHalf?: number, extOverhang?: number, extGap?: number, isManual?: boolean }} [opts]
 * @returns {object | null}
 */
export function computeDimensionLineGeometry(stroke, opts = {}) {
  if (!isStraightLineStroke(stroke, 24)) return null;
  const pts = stroke.points;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthPx = Math.hypot(dx, dy);
  if (lengthPx < 24) return null;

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
  const offset = rawOffset === 0 ? CAD_DIM_BASE_OFFSET : rawOffset;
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
    if (!s || !isStraightLineStroke(s, 24)) continue;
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

