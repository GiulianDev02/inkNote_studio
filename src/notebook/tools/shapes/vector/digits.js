// Worker only. The profile is read locally. Nothing is written to storage.
import { adjustLogits, fineTune, makeControls } from './fine-tune.js';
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

export function createDigitModel() {
  const [first, second, classify] = encoded.map(dense);
  const input = new Float32Array(INPUTS);
  const embed = x => relu(second(relu(first(x))));
  const project = x => {
    const hidden = embed(x).slice();
    return { hidden, scores: classify(hidden).slice() };
  };
  let controls = null;
  let active = null;
  let delta = null;

  function prepare(profile) {
    if (profile === active) return Boolean(delta);
    delta?.fill(0);
    delta = null;
    active = profile;
    if (Object.entries(profile?.symbols || {}).some(([id, entry]) =>
      id.startsWith('digit_') && entry?.mode === 'add' && entry.samples?.length)) {
      controls ??= makeControls(project);
      delta = fineTune(profile, project, controls);
    }
    return Boolean(delta);
  }

  function predict(paths, profile = null) {
    prepare(profile);
    if (!describe(paths, input)) return null;
    const hidden = embed(input);
    const scores = adjustLogits(classify(hidden), hidden, delta);
    let best = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
    if (best === 10 || profile?.symbols?.['digit_' + best]?.mode === 'replace') return null;
    let sum = 0;
    for (const score of scores) sum += Math.exp(score - scores[best]);
    return { symbol: String(best), confidence: 1 / sum };
  }
  predict.prepare = prepare;
  return predict;
}
