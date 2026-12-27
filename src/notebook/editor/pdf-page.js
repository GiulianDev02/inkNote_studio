import { strokePointCount } from '../../shared/persistence/stroke-points.js';
import { peekPackedStrokes } from '../../shared/persistence/lazy-strokes.js';
import { unpackStrokes } from '../../shared/persistence/serialization.js';
import {
  serializeStrokeForRenderWorker, encodeTileBatchStrokes, decodeTileBatchStrokes
} from '../render/tiles/tile-renderer.js';

function pageFields(p, idx) {
  const rawBoxes = Array.isArray(p?.textBoxes) ? p.textBoxes : [];
  const textBoxes = [];
  for (let i = 0; i < rawBoxes.length; i++) {
    const tb = rawBoxes[i];
    if (!tb || typeof tb !== 'object') continue;
    textBoxes.push({
      id: tb.id || `tb_${idx}_${i}`,
      x: tb.x || 0,
      y: tb.y || 0,
      width: tb.width || 240,
      height: tb.height || 0,
      text: typeof tb.text === 'string' ? tb.text : '',
      fontFamily: tb.fontFamily || 'sans',
      fontSize: tb.fontSize || 18,
      bold: !!tb.bold,
      italic: !!tb.italic,
      underline: !!tb.underline,
      strikethrough: !!tb.strikethrough,
      highlightColor: tb.highlightColor || null,
      lineHeight: typeof tb.lineHeight === 'number' ? tb.lineHeight : 1.35,
      align: tb.align || 'left',
      color: tb.color || '#000000',
      angle: typeof tb.angle === 'number' ? tb.angle : 0,
      ...(tb.isSymbol ? { isSymbol: true } : {})
    });
  }
  return { index: p?.index ?? idx, textBoxes };
}

function serializeStrokes(strokes) {
  const result = [];
  for (const raw of strokes) {
    const stroke = serializeStrokeForRenderWorker(raw);
    if (stroke?.points.length) result.push(stroke);
  }
  return result;
}

// Main-thread fallback also reads only the page currently being drawn.
export function serializePdfPage(page, index) {
  const raw = peekPackedStrokes(page);
  const strokes = raw ? unpackStrokes(raw) : page?.strokes;
  return { ...pageFields(page, index), strokes: serializeStrokes(strokes || []) };
}

export function serializePagesForPdfExport(pages) {
  return Array.isArray(pages) ? pages.map(serializePdfPage) : [];
}

// Never transfer buffers referenced by a live page, history or _packedCache.
export function preparePdfPage(page, index) {
  const fields = pageFields(page, index);
  const raw = peekPackedStrokes(page);
  if (raw) {
    const transfer = [];
    const packed = raw.map(stroke => {
      if (!stroke?.packed) return stroke;
      const copy = { ...stroke };
      for (const key of ['packed', 'twist']) {
        const data = stroke[key];
        if (data instanceof Float32Array) {
          copy[key] = data.slice();
          transfer.push(copy[key].buffer);
        }
      }
      return copy;
    });
    return { page: { ...fields, packed }, transfer };
  }
  const strokes = (page?.strokes || []).filter(s => strokePointCount(s));
  const batch = encodeTileBatchStrokes(strokes, { fullPrecision: true });
  return { page: { ...fields, batch }, transfer: [batch.packedPoints.buffer] };
}

export function decodePdfPage({ index, textBoxes, packed, batch }) {
  const strokes = packed ? serializeStrokes(unpackStrokes(packed)) : decodeTileBatchStrokes(batch);
  return { index, textBoxes, strokes };
}
