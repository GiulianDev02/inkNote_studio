// Run in a separate Node process. Never imported by the application.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { corpus, calibration } from './recognition/corpus.js';
import { baseline } from './recognition/measure.js';
import { loadMnist } from './recognition/mnist.mjs';
import { USER_CALIBRATABLE_SYMBOLS, matchUserSymbolProfile } from '../src/notebook/tools/shapes/user-symbol-profile.js';

const cases = corpus().filter(item => item.zoom === 2 && item.orientation === 'horizontal');
const singles = cases.filter(item => item.kind === 'single');
const probe = singles.map(({ strokes }) => strokes.map(({ points }) => ({
  points: points.map(({ x, y }) => ({ x: 2 * x, y: 2 * y }))
})));
const profile = calibration();
const report = { node: process.version, platform: process.platform, arch: process.arch, isolated: singles.length };
function percentile(values, p) {
  return Number(values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(5));
}

function measure(items, run, rounds = 40) {
  let exact = 0;
  for (let pass = 0; pass < 10; pass++) {
    for (const item of items) {
      const result = run(item);
      if (!pass && item.expected && result === item.expected) exact++;
    }
  }
  const times = [];
  const start = process.cpuUsage();
  for (let pass = 0; pass < rounds; pass++) {
    for (const item of items) {
      const t = performance.now();
      run(item);
      times.push(performance.now() - t);
    }
  }
  const cpu = process.cpuUsage(start);
  return { calls: times.length, exact: items[0].expected ? exact : undefined,
    medianMs: percentile(times, 0.5), p95Ms: percentile(times, 0.95),
    cpuMsPerCall: Number(((cpu.user + cpu.system) / 1000 / times.length).toFixed(5)) };
}

// Use the same one-stroke samples for the cost sweep. Duplicates deliberately
// control the number of distance evaluations. Never score their predictions.
function stressProfile(classes, samples) {
  const ids = USER_CALIBRATABLE_SYMBOLS.filter(s => classes === 39 || s.category === 'number');
  const symbols = {};
  ids.forEach(({ id }, i) => {
    const sample = profile.symbols['digit_' + (i % 10)].samples[0];
    symbols[id] = { mode: 'add', samples: Array.from({ length: samples }, () => structuredClone(sample)) };
  });
  return { ...profile, symbols };
}

async function idle() {
  const start = process.cpuUsage();
  const t = performance.now();
  await sleep(500);
  const cpu = process.cpuUsage(start);
  return { wallMs: performance.now() - t, processCpuMs: (cpu.user + cpu.system) / 1000 };
}

if (process.argv[2]) {
  await sleep(600);
  const empty = await idle();
  const t0 = performance.now();
  const net = loadMnist(readFileSync(process.argv[2]));
  const t1 = performance.now();
  net.predict(singles[0].strokes);
  const firstMs = performance.now() - t1;
  await sleep(600);
  const resident = await idle();
  // Independent NumPy reference on the last synthetic glyph (barred 7).
  net.predict(singles.at(-1).strokes);
  const reference = [-17.68801, 5.5687513, 14.218488, -0.43799725, 5.433794,
    -7.0508614, -15.084123, 20.118877, -3.8298264, -6.598594];
  if (!net.scores.every((score, i) => Math.abs(score - reference[i]) < 0.0001)) {
    throw Error('MNIST output mismatch');
  }
  report.mnist = { initMs: t1 - t0, firstMs, arraysBytes: net.allocated, empty, resident,
    isolated: measure(singles, item => net.predict(item.strokes)),
    forwardOnly: measure([{}], () => net.forward(), 200) };
}
report.general = measure(singles, item => baseline(item, null)?.text);
report.calibrated = measure(singles, item => baseline(item, profile)?.text);
const amounts = cases.filter(item => item.kind === 'decimal' || item.kind === 'integer');
report.sequenceCount = amounts.length;
report.sequences = measure(amounts, item => baseline(item, profile)?.text, 20);
report.scaling = {};
for (const [classes, count] of [[10, 1], [10, 4], [39, 1], [39, 4]]) {
  const stress = stressProfile(classes, count);
  const results = {};
  for (const all of [false, true]) {
    const opts = { allowNumbers: true, allowGreek: all, allowMath: all };
    results[all ? 'all' : 'digits'] = measure(probe, strokes =>
      matchUserSymbolProfile(strokes.at(-1).points, strokes.slice(0, -1), stress, opts), 100);
  }
  report.scaling[classes + 'x' + count] = results;
}
console.log(JSON.stringify(report, null, 2));
