import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpus, calibration, crossbarPairs } from './corpus.js';
import { baseline, classify, measure } from './measure.js';

test('Bench isolates synthetic calibration and covers the CAD matrix', () => {
  const cases = corpus();
  const valid = cases.filter(r => r.expected !== null);
  assert.equal(valid.length, 777);
  assert.equal(cases.length - valid.length, 168);
  assert.deepEqual(new Set(valid.map(r => r.zoom)), new Set([2, 3, 4]));
  assert.equal(new Set(valid.map(r => r.orientation)).size, 7);
  assert.equal(Object.keys(calibration().symbols).length, 10);
  assert.equal(cases.find(r => r.label === '123.5').expected, '123,5');
  for (const item of valid.filter(r => r.label === '123,5' && r.style === 'canonical')) {
    assert.equal(baseline(item, null)?.text, item.expected);
  }
});

test('Abstention, ambiguity and wrong answers remain separate', () => {
  assert.equal(classify(null, null), 'rejected');
  assert.equal(classify(null, { alternatives: ['3', '5'] }), 'falseProposal');
  assert.equal(classify('7', null), 'missed');
  assert.equal(classify('7', { alternatives: ['1', '7'] }), 'amongChoices');
  assert.equal(classify('7', { alternatives: ['1', '2'] }), 'wrongChoices');
  assert.equal(classify('475', { text: '4,75' }), 'wrong');
  const rows = [{ expected: '1' }, { expected: '2' }, { expected: null }];
  const report = measure(rows, null, () => ({ text: '1' }), 3);
  assert.equal(report.all.total, 3);
  assert.equal(report.all.exactPct, 50);
  assert.equal(report.all.falseProposal, 1);
});

test('Paired control moves only the crossbar, with no change to the original input', () => {
  const pairs = crossbarPairs(corpus());
  assert.equal(pairs.length, 18);
  const profile = calibration();
  for (const { item, raised } of pairs) {
    for (const [i, stroke] of item.strokes.entries()) {
      if (i !== 3) assert.deepEqual(stroke, raised.strokes[i]);
      else stroke.points.forEach((p, j) => {
        const q = raised.strokes[i].points[j];
        assert.ok(Math.abs(Math.hypot(p.x - q.x, p.y - q.y) * item.zoom - 2) < 1e-8);
      });
    }
    assert.equal(baseline(raised, profile)?.text, item.expected);
  }
});
