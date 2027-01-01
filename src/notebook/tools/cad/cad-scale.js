/**
 * @module notebook/tools/cad/cad-scale
 *
 * Motore matematico puro per scala tecnica e conversioni CAD (zero DOM / zero state).
 *
 * Riferimento fisico del foglio:
 *   BASE_CSS_PX_PER_MM = 96 / 25.4 (~3.77952756 px per mm su carta a 1:1).
 *   Un foglio A4 verticale (794 x 1123 px) misura ~210 x 297 mm su carta, quindi
 *   in scala 1:100 corrisponde a ~21,0 x 29,7 m.
 */

import { BASE_CSS_PX_PER_MM } from '../../../shared/core/platform.js';

export const CAD_UNITS = ['mm', 'cm', 'm'];
export const DEFAULT_CAD_UNIT = 'm';
export const DEFAULT_CAD_SCALE_DENOMINATOR = 100;
export const CAD_STANDARD_SCALES = [1, 10, 20, 50, 100, 200, 500];

export const MIN_CAD_SCALE_DENOMINATOR = 0.01;
export const MAX_CAD_SCALE_DENOMINATOR = 100000;

export const UNIT_TO_MM = {
  mm: 1,
  cm: 10,
  m: 1000
};

/**
 * Normalizza l'unità di misura CAD ('mm' | 'cm' | 'm').
 * @param {unknown} unit
 * @returns {'mm'|'cm'|'m'}
 */
export function normalizeCadUnit(unit) {
  return CAD_UNITS.includes(unit) ? unit : DEFAULT_CAD_UNIT;
}

/**
 * Normalizza il denominatore di scala N in `1:N`.
 * Accetta interi o decimali positivi entro [0.01, 100000].
 * @param {unknown} value
 * @param {number} [fallback=DEFAULT_CAD_SCALE_DENOMINATOR]
 * @returns {number}
 */
export function normalizeCadScaleDenominator(value, fallback = DEFAULT_CAD_SCALE_DENOMINATOR) {
  const num = typeof value === 'string' ? parseCadNumberInput(value) : Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const clamped = Math.max(MIN_CAD_SCALE_DENOMINATOR, Math.min(MAX_CAD_SCALE_DENOMINATOR, num));
  // Arrotonda a max 2 decimali per evitare rumore float tipo 99.99999999999
  return Math.round(clamped * 100) / 100;
}

/**
 * Verifica se il denominatore coincide con una scala tecnica standard.
 * @param {number} denominator
 * @returns {boolean}
 */
export function isStandardCadScale(denominator) {
  const norm = normalizeCadScaleDenominator(denominator);
  return CAD_STANDARD_SCALES.some(s => Math.abs(s - norm) < 1e-6);
}

/**
 * Parsifica un numero inserito dall'utente (supporta virgola italiana e punto).
 * Esempi validi: "4,50", "4.50", "1 200,5", "100".
 * Restituisce NaN se non valido o vuoto.
 * @param {unknown} raw
 * @returns {number}
 */
export function parseCadNumberInput(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== 'string') return NaN;
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return NaN;

  let normalized = cleaned;
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  if (hasComma && hasDot) {
    // Usa l'ultimo separatore come separatore decimale
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  }

  if (!/^[+-]?\d+(\.\d+)?$/.test(normalized)) return NaN;
  const val = Number(normalized);
  return Number.isFinite(val) ? val : NaN;
}

/**
 * Quanti pixel pagina corrispondono a 1 unità reale nella scala `1:denominator`.
 * @param {number} denominator
 * @param {'mm'|'cm'|'m'} unit
 * @returns {number}
 */
export function pxPerCadUnit(denominator = DEFAULT_CAD_SCALE_DENOMINATOR, unit = DEFAULT_CAD_UNIT) {
  const denom = normalizeCadScaleDenominator(denominator);
  const safeUnit = normalizeCadUnit(unit);
  const paperMmPerRealUnit = UNIT_TO_MM[safeUnit] / denom;
  return BASE_CSS_PX_PER_MM * paperMmPerRealUnit;
}

/**
 * Converte una lunghezza in pixel pagina nella misura reale nell'unità richiesta.
 * @param {number} px
 * @param {number} [denominator=DEFAULT_CAD_SCALE_DENOMINATOR]
 * @param {'mm'|'cm'|'m'} [unit=DEFAULT_CAD_UNIT]
 * @returns {number}
 */
export function pxToCadUnits(px, denominator = DEFAULT_CAD_SCALE_DENOMINATOR, unit = DEFAULT_CAD_UNIT) {
  if (!Number.isFinite(px) || px <= 0) return 0;
  const denom = normalizeCadScaleDenominator(denominator);
  const safeUnit = normalizeCadUnit(unit);
  const paperMm = px / BASE_CSS_PX_PER_MM;
  const realMm = paperMm * denom;
  return realMm / UNIT_TO_MM[safeUnit];
}

/**
 * Converte una lunghezza reale nell'unità indicata in pixel pagina.
 * @param {number} value
 * @param {number} [denominator=DEFAULT_CAD_SCALE_DENOMINATOR]
 * @param {'mm'|'cm'|'m'} [unit=DEFAULT_CAD_UNIT]
 * @returns {number}
 */
export function cadUnitsToPx(value, denominator = DEFAULT_CAD_SCALE_DENOMINATOR, unit = DEFAULT_CAD_UNIT) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const denom = normalizeCadScaleDenominator(denominator);
  const safeUnit = normalizeCadUnit(unit);
  const realMm = value * UNIT_TO_MM[safeUnit];
  const paperMm = realMm / denom;
  return paperMm * BASE_CSS_PX_PER_MM;
}

/**
 * Formatta un numero con virgola decimale italiana.
 * @param {number} value
 * @param {number} decimals
 * @param {boolean} [trimTrailingZeros=false]
 * @returns {string}
 */
export function formatItalianNumber(value, decimals = 2, trimTrailingZeros = false) {
  if (!Number.isFinite(value)) return '0';
  let str = value.toFixed(decimals);
  if (trimTrailingZeros && decimals > 0) {
    str = str.replace(/\.?0+$/, '');
  }
  return str.replace('.', ',');
}

/**
 * Formatta il rapporto di scala `1:N` (es. "1:100", "1:98,4").
 * @param {number} denominator
 * @returns {string}
 */
export function formatCadScaleRatio(denominator) {
  const norm = normalizeCadScaleDenominator(denominator);
  const isInt = Math.abs(norm - Math.round(norm)) < 0.005;
  if (isInt) return `1:${Math.round(norm)}`;
  return `1:${formatItalianNumber(norm, 2, true)}`;
}

/**
 * Formatta una lunghezza reale con la relativa unità di misura.
 * @param {number} value
 * @param {'mm'|'cm'|'m'} [unit=DEFAULT_CAD_UNIT]
 * @param {{ decimals?: number, trimZeros?: boolean }} [opts]
 * @returns {string}
 */
export function formatCadLength(value, unit = DEFAULT_CAD_UNIT, opts = {}) {
  const safeUnit = normalizeCadUnit(unit);
  const safeVal = Number.isFinite(value) ? Math.max(0, value) : 0;
  let decimals = opts.decimals;
  if (decimals == null) {
    if (safeUnit === 'm') decimals = safeVal > 0 && safeVal < 0.1 ? 3 : 2;
    else if (safeUnit === 'cm') decimals = 1;
    else decimals = safeVal > 0 && safeVal < 10 ? 1 : 0;
    // Keep fractional dimensions (e.g. 123,5 mm) without exposing tiny
    // reconstruction errors in integer measurements.
    if (safeVal >= 0.001 && Math.abs(safeVal - Number(safeVal.toFixed(decimals))) > 0.0005) {
      decimals = 3;
      return formatItalianNumber(safeVal, decimals, true) + ' ' + safeUnit;
    }
  }
  return `${formatItalianNumber(safeVal, decimals, Boolean(opts.trimZeros))} ${safeUnit}`;
}

/**
 * Restituisce le dimensioni reali del foglio corrente in base a scala e orientamento.
 * @param {number} pageWidthPx
 * @param {number} pageHeightPx
 * @param {number} [denominator=DEFAULT_CAD_SCALE_DENOMINATOR]
 * @param {'mm'|'cm'|'m'} [unit=DEFAULT_CAD_UNIT]
 * @returns {{ width: number, height: number, unit: 'mm'|'cm'|'m', label: string }}
 */
export function computePageAreaCad(
  pageWidthPx,
  pageHeightPx,
  denominator = DEFAULT_CAD_SCALE_DENOMINATOR,
  unit = DEFAULT_CAD_UNIT
) {
  const safeUnit = normalizeCadUnit(unit);
  const width = pxToCadUnits(pageWidthPx, denominator, safeUnit);
  const height = pxToCadUnits(pageHeightPx, denominator, safeUnit);
  const decimals = safeUnit === 'm' ? 1 : 0;
  const wStr = formatItalianNumber(width, decimals, safeUnit !== 'm');
  const hStr = formatItalianNumber(height, decimals, safeUnit !== 'm');
  return {
    width,
    height,
    unit: safeUnit,
    label: `${wStr} × ${hStr} ${safeUnit}`
  };
}

/**
 * Calcola il denominatore di scala `1:N` a partire da un segmento misurato in pixel
 * sulla pagina e dalla sua misura reale inserita dall'utente.
 *
 * Esempio: 45 mm su carta (~170.08 px) = 4.50 m reali (4500 mm) → N = 100 (`1:100`).
 *
 * @param {number} segmentPx
 * @param {number} realValue
 * @param {'mm'|'cm'|'m'} [unit=DEFAULT_CAD_UNIT]
 * @returns {number|null} null se i parametri non sono validi
 */
export function calibrateDenominatorFromSegmentPx(segmentPx, realValue, unit = DEFAULT_CAD_UNIT) {
  if (!Number.isFinite(segmentPx) || segmentPx <= 0) return null;
  if (!Number.isFinite(realValue) || realValue <= 0) return null;
  const safeUnit = normalizeCadUnit(unit);
  const paperMm = segmentPx / BASE_CSS_PX_PER_MM;
  if (paperMm <= 0) return null;
  const realMm = realValue * UNIT_TO_MM[safeUnit];
  const rawDenom = realMm / paperMm;
  if (!Number.isFinite(rawDenom) || rawDenom <= 0) return null;
  return normalizeCadScaleDenominator(rawDenom);
}

/**
 * Restituisce la scala standard più vicina (su scala logaritmica per proporzionalità
 * percepita) e lo scarto percentuale relativo.
 * @param {number} denominator
 * @returns {{ scale: number, relativeError: number }}
 */
export function findNearestStandardScale(denominator) {
  const norm = normalizeCadScaleDenominator(denominator);
  let best = CAD_STANDARD_SCALES[0];
  let bestLogDist = Infinity;
  for (const s of CAD_STANDARD_SCALES) {
    const logDist = Math.abs(Math.log(norm / s));
    if (logDist < bestLogDist) {
      bestLogDist = logDist;
      best = s;
    }
  }
  const relativeError = Math.abs(norm - best) / best;
  return { scale: best, relativeError };
}

/**
 * Estrae gli estremi e la lunghezza della corda da un tratto (Stroke).
 * Utile per calibrare la scala direttamente da una linea esistente/selezionata.
 * @param {{ points?: Array<{x:number,y:number}>, isShape?: boolean } | null | undefined} stroke
 * @param {number} [minLengthPx=4]
 * @returns {{ startPt: {x:number,y:number}, endPt: {x:number,y:number}, lengthPx: number, isStraight: boolean } | null}
 */
export function extractLineLengthFromStroke(stroke, minLengthPx = 4) {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const startPt = pts[0];
  const endPt = pts[pts.length - 1];
  if (!startPt || !endPt || !Number.isFinite(startPt.x) || !Number.isFinite(endPt.x)) return null;

  const lengthPx = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
  if (lengthPx < minLengthPx) return null;

  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (!p0 || !p1) continue;
    pathLen += Math.hypot(p1.x - p0.x, p1.y - p0.y);
  }
  const straightness = pathLen > 0 ? lengthPx / pathLen : 0;
  const isStraight = Boolean(stroke?.isShape || stroke?.shapeType === 'line' || straightness >= 0.92);

  return { startPt: { x: startPt.x, y: startPt.y }, endPt: { x: endPt.x, y: endPt.y }, lengthPx, isStraight };
}

/**
 * Distanza minima di un punto P da un segmento AB.
 * @param {{x:number,y:number}} p
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @returns {number}
 */
export function pointToSegmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Trova il tratto/segmento più vicino a un punto di tocco (tap) sulla pagina.
 * @param {Array} strokes
 * @param {{x:number,y:number}} point
 * @param {number} [maxDistance=18]
 * @returns {{ stroke: object, startPt: {x:number,y:number}, endPt: {x:number,y:number}, lengthPx: number, distance: number, isStraight: boolean } | null}
 */
export function findNearestStrokeSegment(strokes, point, maxDistance = 18) {
  if (!Array.isArray(strokes) || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return null;
  }
  let best = null;
  let bestScore = Infinity;

  for (const stroke of strokes) {
    const info = extractLineLengthFromStroke(stroke, 6);
    if (!info) continue;
    const pts = stroke.points;
    let minDist = Infinity;
    if (info.isStraight) {
      minDist = pointToSegmentDistance(point, info.startPt, info.endPt);
    } else {
      for (let i = 1; i < pts.length; i++) {
        const d = pointToSegmentDistance(point, pts[i - 1], pts[i]);
        if (d < minDist) minDist = d;
      }
    }
    if (minDist > maxDistance) continue;
    // Preferisce leggermente linee dritte/shape se molto vicine
    const score = info.isStraight ? minDist * 0.85 : minDist;
    if (score < bestScore) {
      bestScore = score;
      best = { stroke, ...info, distance: minDist };
    }
  }
  return best;
}

// A missing override intentionally inherits the original notebook scale.
export function pageCadScale(state, page = state.pages?.[state.activePageIndex]) {
  const value = page?.cadScaleDenominator ?? state.cadPageScales?.[page?.pageId];
  return normalizeCadScaleDenominator(value, normalizeCadScaleDenominator(state.cadScaleDenominator));
}

export function cadScaleBar(denominator, zoom = 1) {
  const mm = pxToCadUnits(100 / zoom, denominator, 'mm');
  const decade = 10 ** Math.floor(Math.log10(mm));
  const span = [1, 2, 5].filter(n => n * decade <= mm).at(-1) * decade || decade;
  const unit = span >= 1000 ? 'm' : span >= 10 ? 'cm' : 'mm';
  const label = v => Number((v / UNIT_TO_MM[unit]).toPrecision(6)).toString().replace('.', ',');
  return { width: cadUnitsToPx(span, denominator, 'mm') * zoom,
    labels: ['0', label(span / 2), label(span) + ' ' + unit] };
}
