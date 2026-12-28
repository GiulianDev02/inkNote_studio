import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpus, calibration } from './corpus.js';
import { baseline } from './measure.js';
import { recognizeCadWriting } from '../../src/notebook/tools/cad/cad-dimensioning.js';
import { runReleaseRecognitionCore } from '../../src/notebook/tools/shapes/release-recognition-core.js';
import { fineTune } from '../../src/notebook/tools/shapes/vector/fine-tune.js';
import { createDigitModel } from '../../src/notebook/tools/shapes/vector/digits.js';
import { describe, describeSample } from '../../src/notebook/tools/shapes/vector/features.js';
import { setUserSymbolMode, normalizeUserSymbolSample, removeUserSymbol } from '../../src/notebook/tools/shapes/user-symbol-profile.js';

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

test('Fine-tuning runs once per profile, respects Replace and is reversible', () => {
  const personal = calibration();
  const plain = predictDigit([points]);
  const input = cases.find(i => i.label === '2' && i.angle === 0 && i.style === 'perturbed').strokes[0].points;
  const before = predictDigit([input]);
  const snapshot = structuredClone(personal);
  assert.ok(predictDigit.prepare(personal));
  const after = predictDigit([input], personal);
  assert.equal(after.symbol, '2');
  assert.ok(after.confidence > before.confidence);
  assert.deepEqual(predictDigit([input], personal), after);
  assert.deepEqual(personal, snapshot);
  assert.deepEqual(predictDigit([input], structuredClone(personal)), after);
  const onlyTwo = { symbols: {digit_2: personal.symbols.digit_2} };
  assert.deepEqual(predictDigit([input], removeUserSymbol(onlyTwo, 'digit_2')), before);
  assert.equal(predictDigit([points], setUserSymbolMode(personal, 'digit_8', 'replace')), null);
  assert.deepEqual(predictDigit([points]), plain);
});

test('Fine-tuning rolls back if every proposed step breaks a rejection control', () => {
  const personal = { symbols: { digit_2: calibration().symbols.digit_2 } };
  const projection = () => ({ hidden: new Float32Array(48), scores: new Float32Array(11) });
  const control = { ...projection(), label: 10 };
  control.scores[10] = 0.0001;
  const snapshot = structuredClone(control);
  const unrestricted = fineTune(personal, projection, []);
  assert.ok(unrestricted[2 * 49 + 48] / 16 > control.scores[10]);
  assert.equal(fineTune(personal, projection, [control]), null);
  assert.deepEqual(control, snapshot);
});

test('CAD reads both separators and does not substitute geometry for a rejected neural proposal', () => {
  for (const label of ['0,75', '80,06', '5.04']) {
    const item = cases.find(i => i.label === label && i.angle === 0 && !baseline(i, null));
    assert.equal(run(item, null)?.text, item.expected);
  }
  for (const label of ['123,5', '4,50', '7']) {
    const item = cases.find(i => i.label === label && i.angle === 0 && baseline(i, null));
    assert.equal(baseline(item, null)?.text, label);
    assert.equal(run(item, null, () => null), null);
  }
  assert.equal(run(eight, null, () => ({symbol: '8', confidence: 0.9})), null);
});

test('No added proposals on malformed decimal, zero, cross and zigzag controls', () => {
  for (const item of cases.filter(i => !i.expected)) {
    assert.equal(run(item, null), null, item.label + '/' + item.orientation);
  }
});

test('Calibration, CAD and notebook all describe the same 32-point normalized path', () => {
  const paths = [points.map(p => ({x:p.x*4,y:p.y*4}))];
  const sample = normalizeUserSymbolSample(paths);
  assert.deepEqual(describe(paths), describeSample(sample.strokes));
  assert.deepEqual(describe(paths), describe(paths.map(t => t.map(p => ({x: p.x/3+9, y:p.y/3+12})))));
});

test('Notebook reads pre-filter XY in the worker even with no personal examples', () => {
  const numericPoints = points.map(p => ({x: p.x*4, y:p.y*4}));
  const flags = {allowNumbers: true, allowLines: false, neuralNumbers: true};
  const base = {rawPoints: [{x:1,y:1},{x:1,y:2}], numericPoints, flags, stage: 'heavy',
    predictDigit: () => assert.fail('unexpected inference')};
  assert.equal(runReleaseRecognitionCore({...base, flags: {...flags, allowNumbers: false}}).matched, false);
  assert.equal(runReleaseRecognitionCore({...base, stage: 'fast'}).matched, false);
  const answer = runReleaseRecognitionCore({...base, predictDigit});
  assert.equal(answer.source, 'vector');
  assert.equal(answer.symbolText, '8');
  assert.equal(runReleaseRecognitionCore({...base, predictDigit: null}).matched, false);
  assert.equal(runReleaseRecognitionCore({...base, predictDigit: () => ({symbol:'8', confidence:0.91})}).matched, false);
  const userProfile = setUserSymbolMode(calibration(), 'digit_8', 'replace');
  assert.equal(runReleaseRecognitionCore({...base, userProfile, predictDigit}).source, 'user_profile');
});

test('A bar over a recent raw stem completes one glyph and maps the correct target', () => {
  const pair = cases.find(i => i.label === '7' && i.angle === 0 && i.style === 'split');
  const [stem,bar] = pair.strokes.map(s => s.points.map(p=>({x:p.x*pair.zoom,y:p.y*pair.zoom})));
  const result = runReleaseRecognitionCore({
    rawPoints: bar, numericPoints: bar, flags: {allowNumbers:true, allowLines:true, hasNumericPartner:true},
    candidates: [{numericPoints:stem, points:[], origLen:42, origIndex:6}],
    stage:'heavy', predictDigit
  });
  assert.equal(result.symbolText,'7');
  assert.deepEqual(result.removeTargets,[{origIndex:6,origLen:42}]);
});

test('CAD scores digits once per orientation with a lower threshold inside decimals', () => {
  const item = cases.find(i => i.label === '123,5' && i.angle === 0 && i.style === 'canonical');
  const model = () => ({symbol: '8', confidence: 0.99});
  assert.equal(run(item, null, model)?.text, '888,8');
  assert.equal(run({...item, strokes: item.strokes.slice(0, 3)}, null, model), null);
  assert.equal(run(item, null, () => null), null);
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
