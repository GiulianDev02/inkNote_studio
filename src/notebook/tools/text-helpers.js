/**
 * @module features/tools/text-helpers
 *
 * Funzioni pure di normalizzazione e generazione ID per le caselle di testo.
 * Estratto da text.js per evitare cicli con `history/history.js`.
 */

import { PAGE_WIDTH } from '../render/canvas-helpers.js';
import { normalizeTextBoxAngle } from '../render/stroke-geometry.js';
import {
  TEXT_FONTS,
  TEXT_PAD_Y,
  normalizeTextLineHeight
} from '../render/text-box-render.js';

export const DEFAULT_BOX_WIDTH = 260;
export const MIN_BOX_WIDTH = 80;
export const SYMBOL_MIN_BOX_WIDTH = 24;

export function generateTextBoxId() {
  return `tb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function _normalizeHighlightColor(val) {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  if (!s) return null;
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return '#' + s.slice(1).split('').map(c => c + c).join('').toLowerCase();
  }
  return null;
}

export function normalizeTextBox(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = typeof raw.text === 'string' ? raw.text : '';
  const fontSize = (typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize))
    ? Math.max(10, Math.min(72, Math.round(raw.fontSize)))
    : 18;
  const isSymbol = !!raw.isSymbol;
  const minW = isSymbol ? SYMBOL_MIN_BOX_WIDTH : MIN_BOX_WIDTH;
  const width = (typeof raw.width === 'number' && Number.isFinite(raw.width))
    ? Math.max(minW, Math.min(PAGE_WIDTH - 16, raw.width))
    : DEFAULT_BOX_WIDTH;
  const x = (typeof raw.x === 'number' && Number.isFinite(raw.x))
    ? Math.max(-50_000, Math.min(50_000, raw.x))
    : 40;
  const y = (typeof raw.y === 'number' && Number.isFinite(raw.y))
    ? Math.max(-50_000, Math.min(50_000, raw.y))
    : 60;
  const lineHeight = normalizeTextLineHeight(raw.lineHeight);
  const height = (typeof raw.height === 'number' && Number.isFinite(raw.height))
    ? Math.max(24, Math.min(50_000, raw.height))
    : Math.ceil(fontSize * lineHeight + TEXT_PAD_Y * 2);

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : generateTextBoxId(),
    x,
    y,
    width,
    height,
    angle: normalizeTextBoxAngle(raw.angle),
    text,
    fontFamily: TEXT_FONTS[raw.fontFamily] ? raw.fontFamily : 'sans',
    fontSize,
    bold: !!raw.bold,
    italic: !!raw.italic,
    underline: !!raw.underline,
    strikethrough: !!raw.strikethrough,
    highlightColor: _normalizeHighlightColor(raw.highlightColor),
    lineHeight,
    align: raw.align === 'center' || raw.align === 'right' ? raw.align : 'left',
    color: typeof raw.color === 'string' && raw.color ? raw.color : '#000000',
    ...(isSymbol ? { isSymbol: true } : {})
  };
}

export function normalizeTextBoxes(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const nb = normalizeTextBox(list[i]);
    if (nb) out.push(nb);
  }
  return out;
}

const BULLET_PREFIX_RE = /^(?:•\s+|-\s+)/;
const NUMBER_PREFIX_RE = /^\d+\.\s+/;

/**
 * Applica o rimuove prefissi di elenco puntato ("• ") o numerato ("1. ")
 * sulle righe coperte dalla selezione [selStart, selEnd] (o sull'intero testo
 * se non è indicata alcuna selezione).
 */
export function toggleTextListPrefix(text, listType, selStart = 0, selEnd = null) {
  const src = typeof text === 'string' ? text : '';
  const type = listType === 'number' ? 'number' : 'bullet';

  if (src === '') {
    const prefix = type === 'number' ? '1. ' : '• ';
    return { text: prefix, selectionStart: prefix.length, selectionEnd: prefix.length };
  }

  const lines = src.split('\n');
  const clampedStart = Math.max(0, Math.min(src.length, Number.isFinite(selStart) ? selStart : 0));
  const clampedEnd = Math.max(
    clampedStart,
    Math.min(src.length, selEnd !== null && Number.isFinite(selEnd) ? selEnd : clampedStart)
  );

  // Map selection range to line indices
  let startLine = 0;
  let endLine = lines.length - 1;
  if (selEnd !== null) {
    let offset = 0;
    startLine = 0;
    endLine = 0;
    for (let i = 0; i < lines.length; i++) {
      const lineEnd = offset + lines[i].length;
      if (clampedStart >= offset && clampedStart <= lineEnd) startLine = i;
      if (clampedEnd >= offset && clampedEnd <= lineEnd) {
        endLine = i;
        break;
      }
      offset = lineEnd + 1;
    }
  }

  const selected = lines.slice(startLine, endLine + 1);
  const nonEmpty = selected.filter(l => l.trim().length > 0);
  const targetLines = nonEmpty.length > 0 ? nonEmpty : selected;
  const matcher = type === 'number' ? NUMBER_PREFIX_RE : BULLET_PREFIX_RE;
  const allHaveTarget = targetLines.every(l => matcher.test(l));

  let seq = 1;
  let deltaBeforeStart = 0;
  let deltaTotalSelected = 0;

  for (let i = startLine; i <= endLine; i++) {
    const orig = lines[i];
    if (orig.trim().length === 0 && nonEmpty.length > 0) continue;

    let next = orig;
    if (allHaveTarget) {
      next = orig.replace(matcher, '');
    } else {
      const stripped = orig.replace(BULLET_PREFIX_RE, '').replace(NUMBER_PREFIX_RE, '');
      const prefix = type === 'number' ? `${seq++}. ` : '• ';
      next = `${prefix}${stripped}`;
    }

    const diff = next.length - orig.length;
    if (i === startLine) deltaBeforeStart = diff;
    deltaTotalSelected += diff;
    lines[i] = next;
  }

  const resultText = lines.join('\n');
  const nextStart = Math.max(0, Math.min(resultText.length, clampedStart + deltaBeforeStart));
  const nextEnd = Math.max(nextStart, Math.min(resultText.length, clampedEnd + deltaTotalSelected));
  return {
    text: resultText,
    selectionStart: nextStart,
    selectionEnd: nextEnd
  };
}
