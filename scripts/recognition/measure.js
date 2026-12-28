import { performance } from 'node:perf_hooks';
import { recognizeCadWriting } from '../../src/notebook/tools/cad/cad-dimensioning.js';

export function classify(expected, result) {
  if (expected === null) return result ? 'falseProposal' : 'rejected';
  if (!result) return 'missed';
  if (result.alternatives?.length) return result.alternatives.includes(expected) ? 'amongChoices' : 'wrongChoices';
  return result.text === expected ? 'exact' : 'wrong';
}

function summary(rows) {
  const ms = rows.flatMap(r => r.ms).sort((a, b) => a - b);
  const percentile = p => Number(ms[Math.ceil(ms.length * p) - 1].toFixed(4));
  const stats = { total: rows.length, exact: 0, wrong: 0, missed: 0, amongChoices: 0, wrongChoices: 0,
    rejected: 0, falseProposal: 0 };
  for (const row of rows) stats[row.outcome]++;
  const valid = stats.total - stats.rejected - stats.falseProposal;
  return { ...stats, exactPct: valid ? Number((100 * stats.exact / valid).toFixed(2)) : null,
    medianMs: percentile(0.5), p95Ms: percentile(0.95) };
}

export function baseline(item, profile) {
  return recognizeCadWriting(item.strokes, item.angle, { physScale: item.zoom, userProfile: profile });
}

// Each case has a single vote even when repeated for timing. No disk I/O,
// worker messaging, UI or preparation of templates inside the timer.
export function measure(cases, profile, predict = baseline, rounds = 3) {
  const rows = cases.map(item => ({ item, ms: [] }));
  for (const item of cases) predict(item, profile);
  for (let pass = 0; pass < rounds; pass++) {
    for (const row of rows) {
      const start = performance.now();
      const result = predict(row.item, profile);
      row.ms.push(performance.now() - start);
      const answer = result?.alternatives ?? result?.text ?? null;
      if (pass && JSON.stringify(answer) !== JSON.stringify(row.answer)) throw Error('Non-deterministic recognition');
      row.answer = answer;
      row.outcome = classify(row.item.expected, result);
    }
  }
  const groups = {};
  for (const key of ['kind', 'style', 'orientation', 'zoom']) {
    for (const value of new Set(cases.map(item => item[key]))) {
      groups[key + ':' + value] = summary(rows.filter(r => r.item[key] === value));
    }
  }
  const errors = rows.filter(r => !['rejected', 'exact'].includes(r.outcome)).map(({ item, answer, outcome }) => {
    const { label, style, orientation, zoom } = item;
    return { label, style, orientation, zoom, answer, outcome };
  });
  return { all: summary(rows), groups, errors };
}
