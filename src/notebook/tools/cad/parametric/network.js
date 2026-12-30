import { addConstraint, cloneSketch, getArc, getPoint, getSegment, segmentLength } from './model.js';
import { partitionSketch } from './components.js';
import { fitSurveyGroup, networkRank, solveSketch, updateConstraintValue } from './solver.js';

// Peso -1: solo verifica; 0: quota esatta; >0: osservazione da compensare.
// Le misure in attesa non modificano mai la geometria corrente.
export function setDiagonal(draft, { id, p1, p2 }, value, weight) {
  const span = segmentLength(draft, { p1, p2 });
  if (!(span > 1e-6 && Number.isFinite(value) && value > 0) || ![-1, 0, 0.25, 1, 4].includes(weight)) return false;
  const c = id ? draft.constraints.find(c => c.id === id && c.type === 'diagonal')
    : addConstraint(draft, { type: 'diagonal', p1, p2 });
  if (!c || c.p1 !== p1 || c.p2 !== p2) return false;
  delete c.observed;
  Object.assign(c, { weight, value: weight === 0 ? span : value, pending: weight > 0 });
  return weight !== 0 || updateConstraintValue(draft, c.id, value, 12, { preserveShape: true }).converged;
}

// Se il primo rilievo era solo un controllo, la prima calibrazione successiva
// deve conservarne la lettura fisica anche se cambia l'unità del modello.
export function rescaleControls(sketch, oldScale, newScale) {
  if (oldScale === newScale) return;
  for (const c of sketch.constraints) {
    if (c.type === 'diagonal' && c.weight === -1) c.value *= oldScale / newScale;
  }
}

function endpoints(sketch, c) {
  if (c.type === 'length') return getSegment(sketch, c.seg);
  if (c.type === 'chord') return getArc(sketch, c.arc);
  return c;
}

export function networkReadings(sketch) {
  const count = { D: 0, L: 0, C: 0 };
  const rows = [];
  for (const c of sketch.constraints) {
    const prefix = { diagonal: 'D', length: 'L', chord: 'C' }[c.type];
    if (!prefix) continue;
    const pair = endpoints(sketch, c);
    const actual = segmentLength(sketch, pair), observed = c.observed ?? c.value;
    rows.push({ id: c.id, name: prefix + ++count[prefix], type: c.type, pending: !!c.pending,
      p1: pair.p1, p2: pair.p2, weight: c.weight ?? 0, observed, actual, residual: actual - observed });
  }
  return rows;
}

export function networkStats(sketch) {
  const { groups, invalid } = partitionSketch(sketch);
  if (invalid) return null;
  let missing = 0, redundancy = 0, count = 0, sum = 0, total = 0, max = 0;
  const flexible = new Set();
  for (const group of groups) {
    const rank = networkRank(group);
    if (!rank) return null;
    const adjusted = group.constraints.filter(c => c.weight > 0 && c.observed != null);
    if (adjusted.length) {
      const fixed = { ...group, constraints: group.constraints.filter(c => !adjusted.includes(c)) };
      const hardRank = networkRank(fixed);
      if (!hardRank) return null;
      // Se un'osservazione non aumenta il rango introduce un controllo interno.
      redundancy += adjusted.length - (rank.rank - hardRank.rank);
      count += adjusted.length;
      for (const c of adjusted) {
        const residual = segmentLength(group, endpoints(group, c)) - c.observed;
        sum += c.weight * residual ** 2;
        total += c.weight;
        max = Math.max(max, Math.abs(residual));
      }
    }
    missing += rank.missing;
    if (rank.missing) for (const p of group.points) flexible.add(p.id);
  }
  return { missing, flexible, count, redundancy, rms: total ? Math.sqrt(sum / total) : 0, max };
}

export function adjustNetwork(sketch, choices = new Map()) {
  const draft = cloneSketch(sketch);
  const weights = new Map();
  for (const c of draft.constraints) {
    if (!['length', 'chord', 'diagonal'].includes(c.type)) continue;
    const choice = choices.get(c.id);
    const weight = choice?.weight ?? c.weight ?? 0;
    const raw = choice?.observed ?? c.observed ?? c.value;
    if (![-1, 0, 0.25, 1, 4].includes(weight) || (weight === -1 && c.type !== 'diagonal') ||
        !Number.isFinite(raw) || raw <= 0) return null;
    c.weight = weight;
    c.value = raw;
    delete c.observed;
    delete c.pending;
    if (weight > 0) weights.set(c.id, weight);
  }
  const { groups, invalid } = partitionSketch(draft);
  if (invalid) return null;
  for (const group of groups) {
    if (!fitSurveyGroup(group, weights)) return null;
  }
  for (const c of draft.constraints) {
    if (!weights.has(c.id)) continue;
    c.observed = c.value;
    c.value = segmentLength(draft, endpoints(draft, c));
    if (!(c.value > 1e-6)) return null;
  }
  if (!solveSketch(draft, { dryRun: true }).converged) return null;
  const stats = networkStats(draft);
  return stats && { draft, ...stats };
}

export function diagonalWritingScene(sketch, diagonal) {
  return { lines: [{ seg: { diagonal }, isShape: true,
    points: [getPoint(sketch, diagonal.p1), getPoint(sketch, diagonal.p2)] }], layouts: [] };
}
