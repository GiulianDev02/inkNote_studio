// Worker-only, deterministic fine-tuning. One trainable row (48 weights and
// bias) per calibrated digit. Neither the frozen MLP nor rejection is rewritten.
import { buildCanonicalDigitGeometry } from '../number-recognition.js';
import { buildCanonicalSymbolGeometry } from '../math-greek-recognition.js';
import { MAX_DIGIT_SAMPLES } from '../user-symbol-profile.js';
import { describe, describeSample } from './features.js';

const WIDTH = 49;
const CLASSES = 11;
const EPOCHS = 20;
const STEP = 0.01;
const PENALTY = 1;

export function adjustLogits(scores, hidden, delta) {
  if (!delta) return scores;
  for (let k = 0; k < 10; k++) {
    const start = k * WIDTH;
    let shift = delta[start + WIDTH - 1];
    for (let j = 0; j < WIDTH - 1; j++) shift += hidden[j] * delta[start + j];
    scores[k] += shift;
  }
  return scores;
}

// Small device-independent reference set, generated once. Shapes here are
// safeguards for training, never an alternate runtime digit recognizer.
export function makeControls(project) {
  const rows = [];
  function add(paths, label) {
    const x = describe(paths);
    if (x) rows.push({ ...project(x), label });
  }
  for (const w of [18, 30]) {
    const box = { minX: 0, minY: 0, w, h: 40 };
    for (let d = 0; d < 10; d++) {
      add([buildCanonicalDigitGeometry('digit_' + d, box).points], d);
    }
    for (const id of ['bracket_right', 'bracket_left', 'integral', 'sigmaLower']) {
      add([buildCanonicalSymbolGeometry(id, box).points], 10);
    }
  }
  add([[{ x: 0, y: 0 }, { x: 0, y: 32 }]], 1);
  add([[0, 1, 0, 1, 0].map((x, i) => ({ x: x * 15, y: i * 7 }))], 10);
  return rows;
}

function top(z) {
  let best = 0;
  for (let i = 1; i < CLASSES; i++) if (z[i] > z[best]) best = i;
  return best;
}

function safe(rows, delta) {
  for (const { scores, hidden, label } of rows) {
    const tuned = adjustLogits(scores.slice(), hidden, delta);
    if (!tuned.every(Number.isFinite)) return false;
    const before = top(scores), after = top(tuned);
    if (before !== after && after !== label) return false;
    // A proposed shift must not turn a rejected example into a false digit.
    if (after !== label && tuned[after] > scores[after] + 0.001) return false;
  }
  return true;
}

export function fineTune(profile, project, controls) {
  const rows = [];
  for (let label = 0; label < 10; label++) {
    const entry = profile?.symbols?.['digit_' + label];
    if (entry?.mode !== 'add') continue;
    for (const sample of entry.samples.slice(0, MAX_DIGIT_SAMPLES)) {
      const features = describeSample(sample.strokes);
      if (features) rows.push({ ...project(features), label });
    }
  }
  if (!rows.length) return null;
  const delta = new Float32Array(WIDTH * CLASSES);
  const grad = new Float64Array(WIDTH);
  for (let k = 0; k < 10; k++) {
    const batch = rows.filter(r => r.label === k);
    if (!batch.length) continue;
    const offset = k * WIDTH;
    // Minimize cross entropy with a margin on personal examples and an L2
    // penalty relative to the shipped weights. Each row starts from zero.
    for (let epoch = 0; epoch < EPOCHS; epoch++) {
      grad.fill(0);
      for (const { scores, hidden } of batch) {
        let target = scores[k] + delta[offset + WIDTH - 1] - 6;
        for (let j = 0; j < hidden.length; j++) target += hidden[j] * delta[offset+j];
        let high = target;
        for (let i = 0; i < CLASSES; i++) if (i !== k) high = Math.max(high, scores[i]);
        const positive = Math.exp(target - high);
        let sum = positive;
        for (let i = 0; i < CLASSES; i++) if (i !== k) sum += Math.exp(scores[i] - high);
        const err = positive / sum - 1;
        for (let j = 0; j < hidden.length; j++) grad[j] += err * hidden[j];
        grad[WIDTH - 1] += err;
      }
      for (let j = 0; j < WIDTH; j++) {
        delta[offset+j] -= STEP * (grad[j] / batch.length + PENALTY * delta[offset+j]);
      }
    }
  }
  // Roll back toward the immutable base instead of keeping a deleted sample
  // or another user's state. A failed check always leaves the base usable.
  for (let i = 0; i < 5; i++) {
    if (safe(controls, delta) && safe(rows, delta)) return delta;
    for (let j = 0; j < delta.length; j++) delta[j] *= 0.5;
  }
  return null;
}
