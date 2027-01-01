import { addConstraint, cloneSketch, getPoint, getSegment, removeConstraint, segmentLength } from './model.js';
import { wallGeometry } from './wall-arc.js';
import { updateConstraintValue } from './solver.js';
import { UNIT_TO_MM } from '../cad-scale.js';
import { computeStrokeBBox, findCandidateLineForAnnotation, resolvePageDimensionLayouts,
  continuesCadWriting, continuesCadCrossbar, CAD_DIM_MIN_ANNOT_DIAG_PX,
  CAD_DIM_MAX_ANNOT_DIM_PX, CAD_MAX_INPUT_STROKES } from '../cad-dimensioning.js';

export function displayLength(length, unit, mmPerUnit) {
  return length * mmPerUnit / UNIT_TO_MM[unit];
}

export function modelLength(value, unit, mmPerUnit) {
  return value * UNIT_TO_MM[unit] / mmPerUnit;
}

export function canCalibrate(sketch) {
  return !sketch.constraints.some(c => ['length', 'radius', 'chord', 'sagitta', 'fixed'].includes(c.type) ||
    (c.type === 'diagonal' && c.weight !== -1));
}

// The pin belongs only to the transaction. No failed trial touches the original
// geometry, including when a new dimension must be inserted before solving.
export function setMeasuredLength(sketch, segId, length, anchor = null) {
  const draft = cloneSketch(sketch);
  const result = measureLengthOnDraft(draft, segId, length, anchor);
  if (result.converged) Object.assign(sketch, draft);
  return result;
}

// Il chiamante possiede già la bozza e la scarta interamente in caso di errore.
export function measureLengthOnDraft(draft, segId, length, anchor = null) {
  const seg = getSegment(draft, segId);
  if (!seg || (anchor && anchor !== seg.p1 && anchor !== seg.p2) ||
      !Number.isFinite(length) || length <= 0) {
    return { converged: false, status: 'conflict', conflicts: [], elapsedMs: 0 };
  }
  const constraint = draft.constraints.find(c => c.type === 'length' && c.seg === segId) ||
    addConstraint(draft, { type: 'length', seg: segId, value: segmentLength(draft, seg) });
  let pin;
  if (anchor && !draft.constraints.some(c => c.type === 'fixed' && c.p === anchor)) {
    const { x, y } = getPoint(draft, anchor);
    pin = addConstraint(draft, { type: 'fixed', p: anchor, x, y });
  }
  const result = updateConstraintValue(draft, constraint.id, length, 10, { preserveShape: true });
  if (result.converged) {
    delete constraint.observed;
    delete constraint.weight;
    if (pin) removeConstraint(draft, pin.id);
  }
  return result;
}

// Keep the same line object for label placement and recognition hit testing.
export function measurementScene(sketch, pageWidth, pageHeight, labelHalfW = 36) {
  const points = new Map(sketch.points.map(p => [p.id, p]));
  const lines = sketch.segments.map(seg => ({
    seg, isShape: true, points: [points.get(seg.p1), points.get(seg.p2)]
  }));
  const measured = new Set(sketch.constraints.filter(c => c.type === 'length').map(c => c.seg));
  const layouts = measured.size ? resolvePageDimensionLayouts(lines, {
    pageWidth, pageHeight, labelHalfW, labelHalfH: 11,
    includeDimension: line => measured.has(line.seg.id)
  }) : [];
  return { lines, layouts, byId: new Map(layouts.map(slot => [slot.stroke.seg.id, slot.geom])) };
}

// Solo dopo la scelta esplicita di una misura, usa la tangente in C come
// riga per le cifre. Non è un segmento del modello e non aggiunge vincoli.
export function wallWritingScene(sketch, arc, metric) {
  const { handle, a, b } = wallGeometry(sketch, arc);
  const dx = (b.x - a.x) / 2, dy = (b.y - a.y) / 2;
  const points = [pointAt(-1), pointAt(1)];
  function pointAt(t) { return { x: handle.x + dx * t, y: handle.y + dy * t }; }
  return { lines: [{ seg: { arc, metric }, isShape: true, points }], layouts: [] };
}

export function extendWriting(scene, job, stroke, scale = 1) {
  const box = computeStrokeBBox(stroke);
  if (!box || Math.max(box.w, box.h) * scale > CAD_DIM_MAX_ANNOT_DIM_PX) return null;
  if (job && !continuesCadWriting(job.last, box, job.angleRad, scale, job.height, job.anchor) &&
      !continuesCadCrossbar(job.strokes, stroke, job.angleRad, scale, job.height)) job = null;
  if (!job) {
    if (box.diag * scale < CAD_DIM_MIN_ANNOT_DIAG_PX) return null;
    const hit = findCandidateLineForAnnotation(scene.lines, box, null, { layouts: scene.layouts, physScale: scale });
    if (!hit) return null;
    job = { seg: hit.stroke.seg, angleRad: hit.uprightAngleRad, strokes: [], height: 0 };
  }
  if (job.strokes.length >= CAD_MAX_INPUT_STROKES) return null;
  return { ...job, strokes: [...job.strokes, stroke], last: box,
    anchor: box.diag * scale >= job.height * 0.65 ? box : job.anchor,
    height: Math.max(box.diag * scale, job.height) };
}
