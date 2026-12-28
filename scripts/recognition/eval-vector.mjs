import { baseline, measure } from './measure.js';
import { calibration, corpus } from './corpus.js';
import { recognizeCadWriting } from '../../src/notebook/tools/cad/cad-dimensioning.js';
import { loadDigits } from './pendigits.mjs';
import { createDigitModel } from '../../src/notebook/tools/shapes/vector/digits.js';
import { createEmptyUserSymbolProfile, upsertUserSymbolSample } from '../../src/notebook/tools/shapes/user-symbol-profile.js';
import { runReleaseRecognitionCore } from '../../src/notebook/tools/shapes/release-recognition-core.js';

const predict = createDigitModel();
const reference = createDigitModel();
const data = loadDigits(process.argv[2], 'tes');
const writers = new Map();
const counts = [0, 1, 2, 4];
let exact = 0;
for (const item of data) {
  const { paths, label, writer } = item;
  if (predict(paths)?.symbol === label) exact++;
  if (!writers.has(writer)) writers.set(writer, { counts: Array(10).fill(0),
    profiles: counts.map(() => createEmptyUserSymbolProfile()), probes: [] });
  const w = writers.get(writer);
  if (w.counts[label] < 4 && paths.length <= 3 && paths.every(p => p.length >= 2)) {
    const index = ++w.counts[label];
    for (const [i, n] of counts.entries()) {
      if (index <= n) w.profiles[i] = upsertUserSymbolSample(w.profiles[i], 'digit_' + label, paths, 'add');
    }
  } else w.probes.push(item);
}
console.log({ total: data.length, exact });
const probes = [...writers.values()].flatMap(w => w.probes);
for (const [i, samples] of counts.entries()) {
  let correct = 0, better = 0, worse = 0, regressions = 0, wrong = 0, adapted = 0;
  const preparation = [];
  const times = [];
  for (const w of writers.values()) {
    const profile = samples ? w.profiles[i] : null;
    const startTrain = performance.now();
    if (predict.prepare(profile)) adapted++;
    preparation.push(performance.now() - startTrain);
    let delta = 0;
    for (const item of w.probes) {
      const was = reference(item.paths)?.symbol === item.label;
      const start = performance.now();
      const result = predict(item.paths, profile);
      const ok = result?.symbol === item.label;
      if (result && !ok) wrong++;
      times.push(performance.now() - start);
      correct += +ok;
      delta += +ok - +was;
      if (was && !ok) regressions++;
    }
    if (delta > 0) better++;
    if (delta < 0) worse++;
  }
  times.sort((a,b) => a-b);
  preparation.sort((a,b) => a-b);
  console.log({ samples, total: probes.length, correct, wrong, better, worse, regressions,
    adapted, preparationMedianMs: preparation[Math.floor(preparation.length/2)],
    medianMs: times[Math.floor(times.length / 2)], p95Ms: times[Math.floor(times.length * 0.95)] });
}

// A separate integration test, not a corpus of naturally written amounts.
// Place three consecutive digits from the same writer on a baseline. No
// labels or boundaries are supplied to the CAD reader.
function amount(items, index) {
  const angle = index % 2 ? Math.PI / 4 : 0;
  const strokes = [];
  for (const [i, item] of items.entries()) {
    const pts = item.paths.flat();
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const left = Math.min(...xs), bottom = Math.max(...ys);
    const scale = 34 / Math.max(Math.max(...xs) - left, bottom - Math.min(...ys));
    if (i === 2) strokes.push({points: index % 4 < 2 ? [{x: 82, y: 33}] : [{x: 83, y: 31}, {x: 80, y: 36}]});
    for (const path of item.paths) strokes.push({ points: path.map(p => ({
      x: (p.x - left) * scale + [0, 40, 90][i], y: 34 + (p.y - bottom) * scale
    })) });
  }
  for (const stroke of strokes) for (const p of stroke.points) {
    const {x, y} = p;
    p.x = (x * Math.cos(angle) - y * Math.sin(angle)) / 3;
    p.y = (x * Math.sin(angle) + y * Math.cos(angle)) / 3;
  }
  const [a,b,c] = items.map(t => t.label);
  return { strokes, expected: a + b + ',' + c, angle, zoom: 3 };
}

const cases = [];
for (const w of writers.values()) {
  for (let i = 0; i + 2 < w.probes.length; i += 3) {
    const item = amount(w.probes.slice(i, i + 3), i / 3);
    if (item.expected !== '00,0') cases.push({ ...item, profile: w.profiles.at(-1) });
  }
}
function neural(item, userProfile) {
  return recognizeCadWriting(item.strokes, item.angle, {physScale: item.zoom, userProfile, predictDigit: predict});
}
// Preserve personal matching and all acceptance thresholds while holding
// the classifier fixed. This isolates the contribution of the learned weights.
const frozen = paths => reference(paths);
function frozenWithProfile(item, userProfile) {
  return recognizeCadWriting(item.strokes, item.angle, {physScale: item.zoom, userProfile, predictDigit: frozen});
}
console.log('CAD frozen with profile', measure(cases, null, item => frozenWithProfile(item, item.profile), 1).all);
for (const run of [baseline, neural]) {
  for (const calibrated of [false, true]) {
    const report = measure(cases, null, item => run(item, calibrated ? item.profile : null), 1);
    console.log(run.name, calibrated, report.all);
  }
  for (const p of [null, calibration()]) console.log('synthetic', run.name, !!p, measure(corpus(), p, run, 1).all);
}

// Exercise the same late stage as the worker for isolated one-stroke digits.
// No other symbols or surrounding ink are supplied here.
for (const [i, model] of [[0, predict], [1, predict], [3, frozen], [3, predict]]) {
  const stats = { samples: counts[i], total: 0, correct: 0, wrong: 0, missed: 0 };
  for (const w of writers.values()) {
    for (const item of w.probes) {
      if (item.paths.length !== 1) continue;
      const r = runReleaseRecognitionCore({
        rawPoints: item.paths[0], flags: { allowNumbers: true, allowLines: false },
        stage: 'heavy', userProfile: w.profiles[i], predictDigit: model
      });
      stats.total++;
      if (r.symbolText === item.label) stats.correct++;
      else if (r.symbolText) stats.wrong++;
      else stats.missed++;
    }
  }
  console.log(model === frozen ? 'notebook frozen with profile' : 'notebook', stats);
}
