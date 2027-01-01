// Formato della sola parte CAD di un record pagina. Stessa rappresentazione
// per IndexedDB e per i dati JSON: nessuna stringa JSON dentro un'altra.
import { MIN_CAD_SCALE_DENOMINATOR, MAX_CAD_SCALE_DENOMINATOR } from '../../notebook/tools/cad/cad-scale.js';
import { validateInkCadDocument } from '../../notebook/tools/cad/parametric/inkcad.js';

const isRecord = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function invalid(field) {
  throw new RangeError('Dati CAD non validi: ' + field);
}

// I metadati possono essere annidati, ma devono sopravvivere anche al passaggio
// via JSON (niente NaN convertiti in null, Map ridotte a {}, cicli, ecc.).
function checkMetadata(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
  if ((!Array.isArray(value) && !isRecord(value)) || ancestors.has(value)) invalid('metadata');
  if (Array.isArray(value) && Object.keys(value).length !== value.length) invalid('metadata');
  ancestors.add(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) checkMetadata(child, ancestors);
  ancestors.delete(value);
}

const rootKeys = ['kind', 'version', 'lengthUnit', 'angleUnit', 'anchorPointId',
  'layers', 'points', 'segments', 'arcs', 'constraints'];
const edgeKeys = ['p1', 'p2', 'layerId'];
const arcKeys = [...edgeKeys, 'cx', 'cy', 'r', 'ccw', 'isFillet', 'segA', 'segB'];
const reading = ['value', 'observed', 'weight', 'offset'];
const constraintKeys = {
  fixed: ['p', 'x', 'y', 'auto'],
  coincident: ['p1', 'p2'],
  pointOnLine: ['p', 'seg'],
  horizontal: ['seg'], vertical: ['seg'],
  parallel: ['segA', 'segB'], perpendicular: ['segA', 'segB'],
  angle: ['segA', 'segB', 'value', 'sign', 'radius'],
  length: ['seg', ...reading],
  diagonal: ['p1', 'p2', ...reading, 'pending'],
  chordH: ['arc'], chordV: ['arc'],
  chord: ['arc', ...reading],
  radius: ['arc', 'value', 'offset'], sagitta: ['arc', 'value', 'offset'],
  tangent: ['arc', 'seg', 'side']
};

function checkKeys(record, keys) {
  if (!isRecord(record)) invalid('record');
  for (const key of Object.keys(record)) {
    if (key === 'metadata') checkMetadata(record.metadata);
    else if (!keys.includes(key)) invalid(key);
  }
}

function checkConstraint(c) {
  if (!isRecord(c) || typeof c.type !== 'string' || !Object.hasOwn(constraintKeys, c.type)) invalid('vincolo');
  checkKeys(c, ['id', 'type', ...constraintKeys[c.type]]);
  for (const key of ['weight', 'observed', 'offset', 'sign', 'side']) {
    if (Object.hasOwn(c, key) && !Number.isFinite(c[key])) invalid(key);
  }
  if (c.radius !== undefined && (!Number.isFinite(c.radius) || c.radius <= 0)) invalid('radius');
  if (Object.hasOwn(c, 'auto') && typeof c.auto !== 'boolean') invalid('auto');
  if (Object.hasOwn(c, 'pending') && typeof c.pending !== 'boolean') invalid('pending');
  // Solo una lettura già compensata ha un valore originale separato.
  const adjusted = c.weight > 0 && !c.pending;
  if (adjusted !== Object.hasOwn(c, 'observed')) invalid('compensazione');
}

function checkDocument(doc) {
  if (!isRecord(doc) || doc.kind !== 'inkcad') invalid('inkCad');
  if (doc.version !== 1) throw new RangeError('Versione InkCAD non supportata');
  checkKeys(doc, rootKeys);
  for (const key of ['layers', 'points', 'segments', 'arcs', 'constraints']) {
    if (!Array.isArray(doc[key])) invalid(key);
  }
  for (const layer of doc.layers) checkKeys(layer, ['id', 'visible']);
  for (const p of doc.points) {
    checkKeys(p, ['id', 'x', 'y', 'virtual']);
    if (Object.hasOwn(p, 'virtual') && typeof p.virtual !== 'boolean') invalid('virtual');
  }
  for (const line of doc.segments) checkKeys(line, ['id', ...edgeKeys]);
  for (const arc of doc.arcs) {
    checkKeys(arc, ['id', ...arcKeys]);
    if (typeof arc.ccw !== 'boolean' || typeof arc.isFillet !== 'boolean' ||
        (!arc.isFillet && (arc.segA !== null || arc.segB !== null))) invalid('arco');
  }
  for (const c of doc.constraints) checkConstraint(c);

  // Verifica unità, ID, layer, pesi e riferimenti senza inizializzare un
  // nuovo schizzo: i valori predefiniti nasconderebbero un record troncato.
  validateInkCadDocument(doc);
  const points = new Map(doc.points.map(p => [p.id, p]));
  function checkSpan(p1, p2) {
    const a = points.get(p1), b = points.get(p2);
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    if (!Number.isFinite(span) || span === 0) invalid('estremi della parete');
  }
  for (const line of doc.segments) checkSpan(line.p1, line.p2);
  for (const arc of doc.arcs) {
    checkSpan(arc.p1, arc.p2);
    checkSpan(arc.cx, arc.p1);
    checkSpan(arc.cx, arc.p2);
  }
}

function checkField(key, value) {
  if (key === 'inkCad') return checkDocument(value);
  if (key !== 'cadScaleDenominator' || !Number.isFinite(value) ||
      value < MIN_CAD_SCALE_DENOMINATOR || value > MAX_CAD_SCALE_DENOMINATOR) invalid(key);
}

function copyField(key, value) {
  checkField(key, value);
  if (key !== 'inkCad') return value;
  const copy = structuredClone(value);
  // Due proprietà opzionali possono essere undefined nei comandi in memoria.
  for (const arc of copy.arcs) if (arc.cy === undefined) delete arc.cy;
  for (const c of copy.constraints) if (c.radius === undefined) delete c.radius;
  return copy;
}

// Assenza = ereditarietà della scala o nessun rilievo. Non consultare la
// vecchia mappa qui: il chiamante deve distinguere un valore ereditato.
export function readCadPageFields(page) {
  if (!isRecord(page)) invalid('pagina');
  const fields = {};
  for (const key of ['cadScaleDenominator', 'inkCad']) {
    if (Object.hasOwn(page, key)) fields[key] = copyField(key, page[key]);
  }
  return fields;
}

// Una rimozione deve essere intenzionale: null e undefined NON sono cancellazioni.
export const CLEAR_CAD_FIELD = Symbol('clearCadField');

// Modifica parziale e atomica: i campi omessi (anche di versioni future)
// restano opachi. Non clonare i buffer di scrittura né sostituire dati illeggibili.
export function writeCadPageFields(page, changes) {
  if (!isRecord(page) || !isRecord(changes)) invalid('pagina');
  const result = { ...page };
  for (const [key, value] of Object.entries(changes)) {
    if (key !== 'cadScaleDenominator' && key !== 'inkCad') invalid(key);
    if (Object.hasOwn(page, key)) checkField(key, page[key]);
    if (value === CLEAR_CAD_FIELD) delete result[key];
    else result[key] = copyField(key, value);
  }
  return result;
}
