import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpus, calibration } from './corpus.js';
import { baseline } from './measure.js';
import { recognizeCadWriting } from '../../src/notebook/tools/cad/cad-dimensioning.js';
import { runReleaseRecognitionCore } from '../../src/notebook/tools/shapes/release-recognition-core.js';
import { createDigitModel } from '../../src/notebook/tools/shapes/vector/digits.js';
import { describe } from '../../src/notebook/tools/shapes/vector/features.js';
import { setUserSymbolMode } from '../../src/notebook/tools/shapes/user-symbol-profile.js';

const predictDigit = createDigitModel();
const cases = corpus();
const eight = cases.find(i => i.label === '8' && i.style === 'perturbed' && i.angle === 0);
const points = eight.strokes[0].points;
const run = (item, userProfile, model = predictDigit) => recognizeCadWriting(item.strokes, item.angle, {
  physScale: item.zoom, userProfile, predictDigit: model
});

test('Vector features reject empty paths, non-finite input, long scribbles and taps', () => {
  for (const paths of [[], [[]], [[{ x: 2, y: 1 }]], [[{ x: NaN, y: 0 }, { x: 1, y: 0 }]],
    [Array.from({ length: 60 }, (_, i) => ({x: i % 2, y: 1}))]]) {
    assert.equal(describe(paths), null);
  }
  assert.equal(predictDigit([points])?.symbol, '8');
  assert.equal(predictDigit([points.map(p => ({ x: p.x * 4 + 200, y: p.y * 4 - 20 }))])?.symbol, '8');
});

test('Prototype matching follows the selected profile, respects Replace and resets', () => {
  const personal = calibration();
  const plain = predictDigit([points]);
  assert.equal(plain.similarity, 0);
  assert.ok(predictDigit([points], personal).similarity > 0.83);
  assert.equal(predictDigit([points], setUserSymbolMode(personal, 'digit_8', 'replace')), null);
  assert.deepEqual(predictDigit([points]), plain);
});

test('CAD reads both separators and falls back on uncertain digits', () => {
  for (const label of ['0,75', '80,06', '5.04']) {
    const item = cases.find(i => i.label === label && i.angle === 0 && !baseline(i, null));
    assert.equal(run(item, null)?.text, item.expected);
  }
  for (const label of ['123,5', '4,50', '7']) {
    const item = cases.find(i => i.label === label && i.angle === 0 && baseline(i, null));
    assert.deepEqual(run(item, null, () => null), baseline(item, null));
  }
  assert.equal(run(eight, null, () => ({symbol: '8', confidence: 0.9})), null);
});

test('No added proposals on malformed decimal, zero, cross and zigzag controls', () => {
  for (const item of cases.filter(i => !i.expected)) {
    assert.deepEqual(run(item, null), baseline(item, null), item.label + '/' + item.orientation);
  }
});

test('Freehand requires the heavy stage, a personal example, high similarity and numbers enabled', () => {
  const rawPoints = points.map(p => ({x: p.x * 4, y: p.y * 4}));
  const flags = {allowNumbers: true, allowLines: false};
  const base = {rawPoints, flags, stage: 'heavy', predictDigit: () => assert.fail('unexpected inference')};
  assert.equal(runReleaseRecognitionCore(base).matched, false);
  const userProfile = calibration();
  delete userProfile.symbols.digit_8;
  const opts = {...base, userProfile};
  runReleaseRecognitionCore({...opts, flags: {...flags, allowNumbers: false}});
  runReleaseRecognitionCore({...opts, stage: 'fast'});
  // Isolate the neural gate from the earlier personal template matcher.
  const proposal = similarity => () => ({symbol: '8', confidence: 1, similarity});
  assert.equal(runReleaseRecognitionCore({...opts, predictDigit: proposal(1)}).matched, false);
  userProfile.symbols.digit_8 = {...calibration().symbols.digit_1};
  assert.equal(runReleaseRecognitionCore({...opts, predictDigit: proposal(0.7)}).matched, false);
  assert.equal(runReleaseRecognitionCore({...opts, predictDigit: proposal(1)}).source, 'vector');
});

test('CAD scores digits once per orientation with a lower threshold inside decimals', () => {
  const item = cases.find(i => i.label === '123,5' && i.angle === 0 && i.style === 'canonical');
  const model = () => ({symbol: '8', confidence: 0.99});
  assert.equal(run(item, null, model)?.text, '888,8');
  assert.equal(run({...item, strokes: item.strokes.slice(0, 3)}, null, model)?.text, '123');
  assert.equal(run(item, null, () => null)?.text, '123,5');
  const original = structuredClone(item);
  assert.equal(run(item, null)?.text, '123,5');
  assert.deepEqual(item, original);
});

test('After a decimal mark the editor receives an incomplete value, never a length', () => {
  for (const item of cases.filter(i => ['123,5', '123.5'].includes(i.label) &&
    ['horizontal', 'parallel'].includes(i.orientation) && i.style === 'canonical')) {
    const ink = item.strokes.slice(0, -1);
    const opts = {physScale: item.zoom, predictDigit};
    assert.equal(recognizeCadWriting(ink, item.angle, opts), null);
    assert.deepEqual(recognizeCadWriting(ink, item.angle, {...opts, preview: true}), {partial:'123,'});
  }
});

test('An alternative orientation cannot silently turn 0,75 into 0,15', () => {
  const profile = calibration();
  for (const item of cases.filter(i => i.orientation === 'upright' && ['0,75','475'].includes(i.label))) {
    const result = run(item, profile);
    assert.ok(result?.text === item.expected || result?.alternatives?.includes(item.expected));
  }
});
