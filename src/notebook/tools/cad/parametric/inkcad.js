// Documento di dominio, non formato di salvataggio. La radice è compatibile
// con il solver: non esiste una seconda copia della geometria da sincronizzare.
import { CAD_LAYERS, createSketch, getArc, getSegment, measurementReading,
  segmentAngle, segmentLength, validMeasurementWeight } from './model.js';
import { partitionSketch } from './components.js';
import { wallGeometry } from './wall-arc.js';

export const INKCAD_VERSION = 1;
const distances = new Set(['length', 'diagonal', 'chord', 'sagitta', 'radius']);

function scaleFields(item, fields, factor) {
  for (const key of fields) {
    if (item[key] == null) continue;
    if (!Number.isFinite(item[key]) || !Number.isFinite(item[key] * factor)) {
      throw new RangeError('Misura InkCAD non finita: ' + key);
    }
    item[key] *= factor;
  }
}

function validateReading(c) {
  if (!distances.has(c.type) && c.type !== 'angle') return;
  const raw = c.observed ?? c.value;
  const weight = c.weight ?? 0;
  if ((c.type === 'angle' && c.radius != null && !Number.isFinite(c.radius)) ||
      (c.offset != null && !Number.isFinite(c.offset)) ||
      !Number.isFinite(raw) || (c.type === 'angle' ? raw < 0 || raw > Math.PI : raw <= 0) ||
      !validMeasurementWeight(c.type, weight) ||
      (c.pending && (c.type !== 'diagonal' || weight <= 0))) {
    throw new RangeError('Lettura InkCAD non valida: ' + c.id);
  }
}

// mmPerUnit converte una sola volta le unità dello schizzo calibrato della
// demo. Non è il denominatore della scala di stampa e non viene memorizzato.
export function createInkCadDocument(source = {}, { mmPerUnit = 1 } = {}) {
  if ((source.version != null && source.version !== INKCAD_VERSION) ||
      (source.kind != null && source.kind !== 'inkcad') ||
      (source.lengthUnit != null && source.lengthUnit !== 'mm') ||
      (source.angleUnit != null && source.angleUnit !== 'rad')) {
    throw new RangeError('Versione o unità InkCAD non supportate');
  }
  if (!Number.isFinite(mmPerUnit) || mmPerUnit <= 0 ||
      ((source.kind === 'inkcad' || source.lengthUnit === 'mm') && mmPerUnit !== 1)) {
    throw new RangeError('Conversione in millimetri non valida o già applicata');
  }
  const doc = createSketch(source);
  doc.kind = 'inkcad';
  doc.version = INKCAD_VERSION;
  doc.lengthUnit = 'mm';
  doc.angleUnit = 'rad';
  doc.layers ??= CAD_LAYERS.map(id => ({ id, visible: true }));
  if (mmPerUnit !== 1) {
    for (const p of doc.points) scaleFields(p, ['x', 'y'], mmPerUnit);
    for (const arc of doc.arcs) scaleFields(arc, ['r'], mmPerUnit);
    for (const c of doc.constraints) {
      if (c.type === 'fixed') scaleFields(c, ['x', 'y'], mmPerUnit);
      if (distances.has(c.type)) scaleFields(c, ['value', 'observed', 'offset'], mmPerUnit);
      if (c.type === 'angle') scaleFields(c, ['radius'], mmPerUnit); // raggio grafico, non l'angolo
    }
  }
  validateInkCadDocument(doc);
  return doc;
}

// Controllo in sola lettura: non completare i campi mancanti di un documento
// già metrico e non clonarlo solo per verificare se sia lecito sostituirlo.
export function validateInkCadDocument(doc) {
  if (doc?.kind !== 'inkcad' || doc.version !== INKCAD_VERSION ||
      doc.lengthUnit !== 'mm' || doc.angleUnit !== 'rad') {
    throw new RangeError('Versione o unità InkCAD non supportate');
  }
  if (!Array.isArray(doc.layers) || doc.layers.length !== CAD_LAYERS.length ||
      !CAD_LAYERS.every(id => doc.layers.some(layer => layer?.id === id && typeof layer.visible === 'boolean'))) {
    throw new RangeError('Layer InkCAD non validi');
  }
  for (const entities of [doc.points, doc.segments, doc.arcs, doc.constraints]) {
    if (!Array.isArray(entities) || entities.some(e => typeof e?.id !== 'string' || !e.id.trim())) {
      throw new RangeError('Identificativo InkCAD non valido');
    }
  }
  for (const c of doc.constraints) validateReading(c);
  const { invalid } = partitionSketch(doc);
  if (invalid || (doc.points.length ? !doc.points.some(p => p.id === doc.anchorPointId) : doc.anchorPointId !== null)) {
    throw new RangeError('Riferimenti InkCAD non validi');
  }
}

// Una quota ha una sola sorgente: il suo vincolo dimensionale. Prima della
// compensazione value è la lettura; in seguito observed conserva l'originale
// e value è il valore imposto al solver. Gli scarti si ricalcolano sulla geometria.
export function inkCadMeasurements(doc) {
  const rows = [];
  for (const c of doc.constraints) {
    let actual;
    switch (c.type) {
      case 'length': actual = segmentLength(doc, getSegment(doc, c.seg)); break;
      case 'diagonal': actual = segmentLength(doc, c); break;
      case 'chord': actual = segmentLength(doc, getArc(doc, c.arc)); break;
      case 'radius': actual = getArc(doc, c.arc).r; break;
      case 'sagitta': actual = wallGeometry(doc, getArc(doc, c.arc)).sagitta; break;
      case 'angle': actual = segmentAngle(doc, getSegment(doc, c.segA), getSegment(doc, c.segB)); break;
      default: continue;
    }
    rows.push({ constraintId: c.id, unit: c.type === 'angle' ? 'rad' : 'mm', ...measurementReading(c, actual) });
  }
  return rows;
}
