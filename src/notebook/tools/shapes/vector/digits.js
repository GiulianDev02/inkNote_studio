// Worker only. The profile is read locally. Nothing is written to storage.
import encoded from './weights.js';
import { describe, INPUTS } from './features.js';

function dense([scale, base64, bias]) {
  const packed = atob(base64);
  const weights = Int8Array.from(packed, c => c.charCodeAt(0));
  const result = new Float32Array(bias.length);
  return input => {
    let k = 0;
    for (let i = 0; i < result.length; i++) {
      let sum = 0;
      for (let j = 0; j < input.length; j++) sum += input[j] * weights[k++];
      result[i] = bias[i] + sum * scale;
    }
    return result;
  };
}

function relu(values) {
  for (let i = 0; i < values.length; i++) if (values[i] < 0) values[i] = 0;
  return values;
}

function similarity(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let j = 0; j < a.length; j++) {
    ab += a[j] * b[j];
    aa += a[j] * a[j];
    bb += b[j] * b[j];
  }
  return ab / Math.sqrt(aa * bb || 1);
}

function expand(flat) {
  const points = [];
  for (let i = 0; i < flat.length; i += 2) points.push({ x: flat[i], y: flat[i + 1] });
  return points;
}

export function createDigitModel() {
  const [first, second, classify] = encoded.map(dense);
  const input = new Float32Array(INPUTS);
  const embed = x => relu(second(relu(first(x))));
  const cache = new WeakMap();

  function templates(profile) {
    if (!profile?.symbols) return null;
    if (cache.has(profile)) return cache.get(profile);
    const list = [];
    for (let i = 0; i < 10; i++) {
      const entry = profile.symbols['digit_' + i];
      if (!entry || entry.mode === 'replace') continue;
      for (const sample of entry.samples ?? []) {
        const x = describe(sample.strokes.map(expand));
        if (x) list.push({ digit: i, input: x, embedding: embed(x).slice() });
      }
    }
    cache.set(profile, list);
    return list;
  }

  return function predict(paths, profile = null) {
    const personal = templates(profile);
    if (!describe(paths, input)) return null;
    const embedding = embed(input);
    const scores = classify(embedding);
    let closest = null;
    if (personal?.length) {
      const matches = new Float32Array(10);
      for (const t of personal) {
        const s = 0.6 * similarity(input, t.input) + 0.4 * similarity(embedding, t.embedding);
        matches[t.digit] = Math.max(matches[t.digit], s);
      }
      for (let d = 0; d < 10; d++) scores[d] += 18 * Math.max(0, matches[d] - 0.74);
      closest = matches;
    }
    let best = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
    if (best === 10 || profile?.symbols?.['digit_' + best]?.mode === 'replace') return null;
    let sum = 0;
    for (const score of scores) sum += Math.exp(score - scores[best]);
    return { symbol: String(best), confidence: 1 / sum, similarity: closest?.[best] ?? 0 };
  };
}
