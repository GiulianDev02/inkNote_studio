/**
 * @module notebook/tools/shapes/symbol-text-box
 *
 * Funzioni pure (zero DOM) per convertire un simbolo matematico o una lettera
 * greca riconosciuti in una casella di testo tipografica compatta (`isSymbol: true`).
 */

import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';
import { getRawStrokeBBox } from '../../render/stroke-geometry.js';
import { TEXT_PAD_X, TEXT_PAD_Y } from '../../render/text-box-render.js';
import { SYMBOL_MIN_BOX_WIDTH, generateTextBoxId } from '../text-helpers.js';

/**
 * Mappa degli ID emessi dai riconoscitori integrati e dal profilo personale
 * verso il carattere Unicode corrispondente e la sua categoria.
 */
export const RECOGNIZED_SYMBOL_MAP = Object.freeze({
  // Lettere greche (17 + varianti multi-tratto)
  alpha: { symbol: 'α', category: 'greek' },
  beta: { symbol: 'β', category: 'greek' },
  beta_2stroke: { symbol: 'β', category: 'greek' },
  gamma: { symbol: 'γ', category: 'greek' },
  deltaLower: { symbol: 'δ', category: 'greek' },
  epsilon: { symbol: 'ε', category: 'greek' },
  zeta: { symbol: 'ζ', category: 'greek' },
  theta: { symbol: 'θ', category: 'greek' },
  theta_2stroke: { symbol: 'θ', category: 'greek' },
  lambda: { symbol: 'λ', category: 'greek' },
  lambda_2stroke: { symbol: 'λ', category: 'greek' },
  mu: { symbol: 'μ', category: 'greek' },
  pi: { symbol: 'π', category: 'greek' },
  pi_3stroke: { symbol: 'π', category: 'greek' },
  sigmaLower: { symbol: 'σ', category: 'greek' },
  phi: { symbol: 'φ', category: 'greek' },
  phi_2stroke: { symbol: 'φ', category: 'greek' },
  psi: { symbol: 'ψ', category: 'greek' },
  psi_2stroke: { symbol: 'ψ', category: 'greek' },
  omegaLower: { symbol: 'ω', category: 'greek' },
  delta_upper: { symbol: 'Δ', category: 'greek' },
  sigmaUpper: { symbol: 'Σ', category: 'greek' },
  greek_sigma_upper: { symbol: 'Σ', category: 'greek' },
  omegaUpper: { symbol: 'Ω', category: 'greek' },

  // Simboli matematici (12, inclusa ⇒)
  paren_left: { symbol: '(', category: 'math' },
  paren_right: { symbol: ')', category: 'math' },
  bracket_left: { symbol: '[', category: 'math' },
  bracket_right: { symbol: ']', category: 'math' },
  brace_left: { symbol: '{', category: 'math' },
  brace_right: { symbol: '}', category: 'math' },
  summation: { symbol: '∑', category: 'math' },
  integral: { symbol: '∫', category: 'math' },
  equals_2stroke: { symbol: '=', category: 'math' },
  not_equal_3stroke: { symbol: '≠', category: 'math' },
  approx_2stroke: { symbol: '≈', category: 'math' },
  implication_arrow: { symbol: '⇒', category: 'math' },

  // Numeri (10 + varianti a 2 tratti)
  digit_0: { symbol: '0', category: 'number' },
  digit_1: { symbol: '1', category: 'number' },
  digit_2: { symbol: '2', category: 'number' },
  digit_3: { symbol: '3', category: 'number' },
  digit_4: { symbol: '4', category: 'number' },
  digit_4_2stroke: { symbol: '4', category: 'number' },
  digit_5: { symbol: '5', category: 'number' },
  digit_5_2stroke: { symbol: '5', category: 'number' },
  digit_6: { symbol: '6', category: 'number' },
  digit_7: { symbol: '7', category: 'number' },
  digit_7_2stroke: { symbol: '7', category: 'number' },
  digit_8: { symbol: '8', category: 'number' },
  digit_9: { symbol: '9', category: 'number' }
});

export function getRecognizedSymbolInfo(kind) {
  if (typeof kind !== 'string') return null;
  return RECOGNIZED_SYMBOL_MAP[kind] || null;
}

function _expandBox(acc, box) {
  if (!box || !Number.isFinite(box.minX) || !Number.isFinite(box.minY)) return acc;
  if (!acc) {
    return {
      minX: box.minX,
      maxX: box.maxX,
      minY: box.minY,
      maxY: box.maxY
    };
  }
  return {
    minX: Math.min(acc.minX, box.minX),
    maxX: Math.max(acc.maxX, box.maxX),
    minY: Math.min(acc.minY, box.minY),
    maxY: Math.max(acc.maxY, box.maxY)
  };
}

/**
 * Calcola il bounding box combinato dello stroke corrente e di tutti gli stroke
 * coinvolti in un riconoscimento multi-tratto.
 */
export function computeCombinedSymbolBBox(stroke, partnerStrokes = [], fallbackBBox = null) {
  let acc = null;
  if (stroke) {
    acc = _expandBox(acc, getRawStrokeBBox(stroke));
  }
  if (Array.isArray(partnerStrokes)) {
    for (let i = 0; i < partnerStrokes.length; i++) {
      acc = _expandBox(acc, getRawStrokeBBox(partnerStrokes[i]));
    }
  }
  if (!acc && fallbackBBox) {
    acc = _expandBox(acc, fallbackBBox);
  }
  if (!acc) return null;
  return {
    ...acc,
    w: Math.max(1, acc.maxX - acc.minX),
    h: Math.max(1, acc.maxY - acc.minY)
  };
}

const SYMBOL_LINE_HEIGHT = 1.15;

/**
 * Costruisce un `textBox` tipografico compatto centrato sul riquadro disegnato.
 */
export function buildSymbolTextBox({
  symbol,
  bbox,
  color = '#000000',
  fontFamily = 'serif',
  id = null,
  pageWidth = PAGE_WIDTH,
  pageHeight = PAGE_HEIGHT
} = {}) {
  if (typeof symbol !== 'string' || !symbol || !bbox) return null;
  const spanW = bbox.w ?? (bbox.maxX - bbox.minX);
  const spanH = bbox.h ?? (bbox.maxY - bbox.minY);
  const rawW = Math.max(8, Number.isFinite(spanW) ? spanW : 18);
  const rawH = Math.max(8, Number.isFinite(spanH) ? spanH : 18);
  const cx = bbox.minX + rawW * 0.5;
  const cy = bbox.minY + rawH * 0.5;

  // I simboli molto larghi/piatti (es. `=`, `≈`, `⇒`) si dimensionano sulla larghezza;
  // quelli verticali o quadrati (es. `α`, `β`, `∫`, `(`) sull'altezza.
  const isWideFlat = symbol === '=' || symbol === '≈' || symbol === '⇒';
  const targetSize = isWideFlat
    ? Math.max(rawH * 1.15, rawW * 0.92)
    : (symbol === '≠'
        ? Math.max(rawH * 1.05, rawW * 0.95)
        : rawH * 1.12);

  // Leave enough room for every digit even with the monospaced family.
  const textUnits = /^[0-9]+(?:[.,][0-9]+)?$/.test(symbol) && symbol.length > 1 ? 0.68 * symbol.length : 0;
  const maxSize = textUnits ? Math.floor((pageWidth - 16 - 2 * TEXT_PAD_X) / textUnits) : 72;
  const fontSize = Math.max(14, Math.min(72, maxSize, Math.round(targetSize)));
  const minInnerW = isWideFlat
    ? Math.max(rawW, fontSize * 1.18)
    : Math.max(rawW, fontSize * Math.max(0.92, textUnits));
  const width = Math.max(
    SYMBOL_MIN_BOX_WIDTH,
    Math.min(pageWidth - 16, Math.ceil(minInnerW + TEXT_PAD_X * 2))
  );
  const height = Math.ceil(fontSize * SYMBOL_LINE_HEIGHT + TEXT_PAD_Y * 2);

  const x = Math.max(8, Math.min(pageWidth - width - 8, Math.round(cx - width * 0.5)));
  const y = Math.max(8, Math.min(pageHeight - height - 8, Math.round(cy - height * 0.5)));

  return {
    id: id || generateTextBoxId(),
    x,
    y,
    width,
    height,
    angle: 0,
    text: symbol,
    fontFamily: fontFamily === 'sans' || fontFamily === 'mono' || fontFamily === 'hand' ? fontFamily : 'serif',
    fontSize,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    highlightColor: null,
    lineHeight: SYMBOL_LINE_HEIGHT,
    align: 'center',
    color: typeof color === 'string' && color ? color : '#000000',
    isSymbol: true
  };
}
