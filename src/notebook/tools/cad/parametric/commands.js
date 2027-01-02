// Comandi in unità del modello (mm e radianti per InkCAD). Nessuna dipendenza
// da DOM, cronologia o profilo. Le istantanee pubblicate sono in sola lettura.
import { partitionSketch } from './components.js';
import { addConstraint, addPoint, addSegment, CAD_LAYERS, cloneSketch, getArc,
  getPoint, getSegment, removeConstraint, samePair, segmentAngle, segmentLength } from './model.js';
import { beginSketchDrag, cadFailure, solveSketch, updateConstraintValue } from './solver.js';
import { canCalibrate, measureLengthOnDraft } from './measurements.js';
import { previewSketchCalibration } from './sketch-calibration.js';
import { createInkCadDocument } from './inkcad.js';
import { rescaleControls, setDiagonal } from './network.js';
import { bendWall, convertWall, measureWall, toggleTangent, wallGeometry } from './wall-arc.js';
import { applyCornerFillet, removeFillet, resizeFillet } from './fillet.js';
import { appendProposal } from './straighten.js';
import { distance, linked, refineEdit, refineTrial, snapTarget, touchesMeasures } from './refine.js';

// Solo il chiamante registra la coppia restituita. Una seconda conferma,
// una pagina cambiata nel frattempo o un conflitto non producono operazioni.
function transaction(base, draft, result, mmPerUnit, snap = null) {
  let open = result.converged && !!draft;
  return {
    result, preview: open ? draft : null, snap,
    cancel() { open = false; },
    commit(current, join = false) {
      if (!open) return null;
      open = false;
      if (current !== base || (join && !snap?.draft)) return null;
      return { before: base, after: join ? snap.draft : draft, mmPerUnit };
    }
  };
}

function endpoint(draft, point) {
  if (point?.id != null) return getPoint(draft, point.id);
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
  return addPoint(draft, point.x, point.y);
}

function createLine(draft, op) {
  const a = endpoint(draft, op.start), b = endpoint(draft, op.end);
  if (!a || !b || a.id === b.id || !distance(a, b)) return false;
  const line = addSegment(draft, a.id, b.id, undefined, op.layerId);
  if (op.axis) {
    if (!['horizontal', 'vertical'].includes(op.axis)) return false;
    addConstraint(draft, { type: op.axis, seg: line.id });
  }
  return true;
}

// La parete semplice porta con sé solo la sua quota. Non eliminare
// riferimenti di raccordi o vincoli che l'editor non sa ancora modificare.
function removeWall(draft, id, isArc) {
  const seg = isArc ? getArc(draft, id) : getSegment(draft, id);
  if (!seg || seg.isFillet || draft.arcs.some(a => a.segA === id || a.segB === id) ||
      linked(draft, seg).some(c => !['length', 'pointOnLine'].includes(c.type))) return false;
  draft.segments = draft.segments.filter(s => s.id !== id);
  draft.arcs = draft.arcs.filter(a => a.id !== id);
  const used = new Set(draft.segments.flatMap(s => [s.p1, s.p2]));
  for (const a of draft.arcs) for (const p of [a.p1, a.p2, a.cx, a.cy]) used.add(p);
  draft.constraints = draft.constraints.filter(c => c.seg !== id && (c.type !== 'pointOnLine' || used.has(c.p)));
  const removed = new Set([seg.p1, seg.p2, seg.cx, seg.cy]);
  if (draft.constraints.some(c => [c.p, c.p1, c.p2].some(p => p && removed.has(p) && !used.has(p)))) return false;
  draft.points = draft.points.filter(p => !removed.has(p.id) || used.has(p.id));
  if (!draft.points.some(p => p.id === draft.anchorPointId)) draft.anchorPointId = draft.points[0]?.id ?? null;
  return true;
}

function toggleAxis(draft, id, desired) {
  const line = getSegment(draft, id);
  const edge = line || getArc(draft, id);
  if (!edge || edge.isFillet) return false;
  const key = line ? 'seg' : 'arc';
  const types = line ? ['horizontal', 'vertical'] : ['chordH', 'chordV'];
  const old = draft.constraints.find(c => c[key] === id && types.includes(c.type));
  if (desired && !types.includes(desired)) return false;
  if (old) {
    if (!desired || desired === old.type) return removeConstraint(draft, old.id);
    old.type = desired;
    return true;
  }
  const a = getPoint(draft, edge.p1), b = getPoint(draft, edge.p2);
  const type = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? types[0] : types[1];
  return addConstraint(draft, { type: desired || type, [key]: id });
}

function togglePin(draft, id) {
  const p = getPoint(draft, id);
  if (!p) return false;
  const old = draft.constraints.find(c => c.type === 'fixed' && c.p === id);
  return old ? removeConstraint(draft, old.id) : addConstraint(draft, { type: 'fixed', p: id, x: p.x, y: p.y });
}

// Confermare di nuovo la stessa lettura non deve eliminare i pesi o la
// compensazione. Due diagonali senza ID sono invece due osservazioni distinte.
function alreadyApplied(base, op) {
  if (op.calibrate) return false;
  return base.constraints.some(c => {
    if (op.type === 'filletRadius') return c.type === 'radius' && c.id === op.id &&
      getArc(base, c.arc)?.isFillet && c.value === op.value;
    if (c.type !== op.type) return false;
    if (['parallel', 'perpendicular'].includes(c.type)) return samePair(c, op);
    if ((c.observed ?? c.value) !== op.value) return false;
    switch (c.type) {
      case 'length': return c.seg === op.seg;
      case 'angle': return samePair(c, op);
      case 'radius': case 'chord': case 'sagitta': return c.arc === op.arc && !getArc(base, c.arc)?.isFillet;
      case 'diagonal': return c.id === op.id && c.p1 === op.p1 && c.p2 === op.p2 && c.weight === op.weight;
      default: return false;
    }
  });
}

function setAngle(draft, op) {
  const { segA, segB, radius, value } = op;
  const a = getSegment(draft, segA), b = getSegment(draft, segB);
  if (!a || !b || a === b) return false;
  const c = draft.constraints.find(item => item.type === 'angle' && samePair(item, op)) ||
    addConstraint(draft, { type: 'angle', segA, segB, value: segmentAngle(draft, a, b), radius });
  return updateConstraintValue(draft, c.id, value, 10);
}

// A differenza della demo il foglio è già metrico. Si può adattare solo
// la componente connessa alla prima quota, lasciando ferme le altre piante.
export function calibrationGroup(doc, id) {
  const group = partitionSketch(doc).groups.find(g => g.segments.some(s => s.id === id));
  if (!group || !canCalibrate(group) || group.segments.length + group.arcs.length < 2) return null;
  const visible = new Set(doc.layers.filter(l => l.visible).map(l => l.id));
  return [...group.segments, ...group.arcs].every(e => visible.has(e.layerId)) ? group : null;
}

function calibrateGroup(draft, op) {
  const group = calibrationGroup(draft, op.seg);
  if (!group || !(op.value > 0) || !Number.isFinite(op.value)) return false;
  const seg = getSegment(group, op.seg);
  const anchor = getPoint(group, seg.p1);
  const factor = op.value / segmentLength(group, seg);
  if (!Number.isFinite(factor)) return false;
  for (const p of group.points) {
    p.x = anchor.x + (p.x - anchor.x) * factor;
    p.y = anchor.y + (p.y - anchor.y) * factor;
  }
  for (const arc of group.arcs) arc.r *= factor;
  for (const c of group.constraints) if (c.type === 'angle' && c.radius != null) c.radius *= factor;
  return addConstraint(draft, { type: 'length', seg: op.seg, value: op.value });
}

function edit(draft, op) {
  switch (op.type) {
    case 'line': return createLine(draft, op);
    case 'removeLine': case 'removeArc': return removeWall(draft, op.id, op.type === 'removeArc');
    case 'reconstruct': return appendProposal(draft, op.proposal, op.layerId);
    case 'refine': return refineEdit(draft, op.edit);
    case 'convert': return convertWall(draft, op.id);
    case 'bend': return bendWall(draft, op.id, op.height);
    case 'fillet': return !!applyCornerFillet(draft, op.segA, op.segB, op.radius);
    case 'tangent': return toggleTangent(draft, op.arc, op.seg);
    case 'axis': return toggleAxis(draft, op.id, op.direction);
    case 'calibrateGroup': return draft.kind === 'inkcad' && calibrateGroup(draft, op);
    case 'pin': return togglePin(draft, op.id);
    case 'remove': return removeConstraint(draft, op.id);
    case 'parallel': case 'perpendicular':
      if (op.segA === op.segB || !getSegment(draft, op.segA) || !getSegment(draft, op.segB)) return false;
      return addConstraint(draft, { type: op.type, segA: op.segA, segB: op.segB });
    case 'length': return measureLengthOnDraft(draft, op.seg, op.value, op.anchor);
    case 'angle': return setAngle(draft, op);
    case 'removeFillet': return removeFillet(draft, getArc(draft, op.id));
    case 'filletRadius': {
      const c = draft.constraints.find(c => c.id === op.id && c.type === 'radius');
      return c && resizeFillet(draft, getArc(draft, c.arc), c, op.value);
    }
    case 'chord': case 'sagitta': case 'radius': return measureWall(draft, op.arc, op.type, op.value);
    case 'diagonal': return setDiagonal(draft, op, op.value, op.weight);
    case 'applyPreview': return true; // rifinitura o compensazione già calcolata
    default: return false;
  }
}

// Nella demo la prima quota cambia il fattore di conversione, non la geometria.
// In InkCAD il documento è già metrico: non deve mai acquisire una seconda scala.
function calibrationSpan(base, op) {
  if (base.kind === 'inkcad' || !canCalibrate(base)) return null;
  if (op.type === 'diagonal' && op.weight !== -1) return segmentLength(base, op);
  if (op.type === 'length') {
    const seg = getSegment(base, op.seg);
    return seg && segmentLength(base, seg);
  }
  const arc = getArc(base, op.arc);
  if (arc && ['chord', 'sagitta', 'radius'].includes(op.type)) return wallGeometry(base, arc)[op.type];
  return null;
}

export function prepareCadCommand(base, op, mmPerUnit = 1) {
  const reject = () => transaction(base, null, cadFailure());
  if (!Number.isFinite(mmPerUnit) || mmPerUnit <= 0 || (base.kind === 'inkcad' && mmPerUnit !== 1) ||
      (op.layerId !== undefined && !CAD_LAYERS.includes(op.layerId))) return reject();
  if (alreadyApplied(base, op)) return transaction(base, null, { converged: true, unchanged: true });
  const source = op.type === 'applyPreview' ? op.draft : base;
  if (!source || source.kind !== base.kind || source.version !== base.version) return reject();
  let draft;
  if (op.type === 'applyPreview' && base.kind === 'inkcad') {
    try { draft = createInkCadDocument(source); }
    catch (error) {
      if (error instanceof RangeError) return reject();
      throw error;
    }
  } else draft = cloneSketch(source);
  let scale = mmPerUnit;
  if (op.calibrate) {
    const span = calibrationSpan(base, op);
    if (!(span > 0) || !Number.isFinite(op.value)) return reject();
    scale = mmPerUnit * op.value / span;
    if (!Number.isFinite(scale) || scale <= 0) return reject();
    rescaleControls(draft, mmPerUnit, scale);
    op = { ...op, value: span, anchor: null };
  }
  const outcome = edit(draft, op);
  if (!outcome) return reject();
  if (outcome.converged === false) return transaction(base, null, outcome);
  // Le quote risolte per continuazione non devono subire un secondo spostamento.
  const result = solveSketch(draft, { softAnchor: true, dryRun: outcome.converged === true });
  result.elapsedMs += outcome.elapsedMs ?? 0;
  return transaction(base, draft, result, scale);
}

// Conversione della selezione isolata (pixel pagina) e prima quota in un solo
// passaggio. Nessuna riscalatura del resto della pagina o del documento esistente.
export function prepareCalibratedSketch(sketch, space, op) {
  const edge = op.type === 'length' ? getSegment(sketch, op.seg)
    : op.type === 'chord' ? getArc(sketch, op.arc)
      : op.type === 'diagonal' && op.weight !== -1 ? op : null;
  if (!edge) return transaction(sketch, null, cadFailure());
  const draft = previewSketchCalibration(sketch, space, { p1: edge.p1, p2: edge.p2, lengthMm: op.value });
  if (!draft) return transaction(sketch, null, cadFailure());
  const prepared = prepareCadCommand(draft, op);
  return transaction(sketch, prepared.preview, prepared.result, 1);
}

// La vista fornisce le tolleranze di aggancio nelle unità del modello.
export function beginVertexMove(base, id, { snapRadius = 0, threshold = 0, tolerance = 0 } = {}) {
  const preview = cloneSketch(base);
  const session = beginSketchDrag(preview, id);
  if (!session) return null;
  const start = getPoint(base, id);
  const eligible = snapRadius > 0 && !start.virtual &&
    !base.arcs.some(a => a.cx === id || (a.isFillet && [a.p1, a.p2].includes(id)));
  let moved = false, closed = false, snap = null, last = null;
  return {
    preview, component: session.component,
    get snap() { return snap; },
    move(target) {
      if (closed) return cadFailure([], 'closed');
      if (!Number.isFinite(target?.x) || !Number.isFinite(target?.y)) {
        snap = null;
        last = cadFailure();
        return last;
      }
      if (distance(start, target) >= threshold) moved = true;
      snap = moved && eligible ? snapTarget(preview, id, target, snapRadius) : null;
      const pos = snap?.point || target;
      last = session.move(pos.x, pos.y, !!snap);
      if (snap) {
        snap.invalid = !last.converged || distance(getPoint(preview, id), pos) > tolerance ||
          (snap.type === 'join' && distance(getPoint(preview, snap.b), pos) > tolerance);
      }
      return last;
    },
    finish(cancel = false) {
      if (closed) return null;
      closed = true;
      if (!session.finish(cancel || !last?.converged)) return null;
      if (snap) {
        const draft = snap.invalid ? null : refineTrial(preview, snap);
        snap = { ...snap, draft, invalid: !draft, measured: !!draft && touchesMeasures(preview, draft) };
      }
      return transaction(base, preview, solveSketch(preview, { dryRun: true }), undefined, snap);
    }
  };
}
