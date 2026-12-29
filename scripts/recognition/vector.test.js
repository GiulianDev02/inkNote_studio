import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpus, calibration } from './corpus.js';
import { baseline } from './measure.js';
import { recognizeCadWriting } from '../../src/notebook/tools/cad/cad-dimensioning.js';
import { runReleaseRecognitionCore } from '../../src/notebook/tools/shapes/release-recognition-core.js';
import { fineTune } from '../../src/notebook/tools/shapes/vector/fine-tune.js';
import { createDigitModel } from '../../src/notebook/tools/shapes/vector/digits.js';
import { describe, describeSample } from '../../src/notebook/tools/shapes/vector/features.js';
import {
  isSimilarDigitSample, sanitizeUserSymbolProfile, upsertUserSymbolSample,
  setUserSymbolMode, normalizeUserSymbolSample, removeUserSymbol
} from '../../src/notebook/tools/shapes/user-symbol-profile.js';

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

test('CAD near misses require a choice and never relax notebook or multi-digit safety', () => {
  const preview = (item, confidence) => recognizeCadWriting(item.strokes, item.angle, {
    physScale: item.zoom, preview: true, predictDigit: () => ({ symbol: '8', confidence })
  });
  assert.deepEqual(preview(eight, 0.99), { alternatives: ['8'] });
  assert.equal(preview(eight, 0.9), null);
  assert.equal(run(eight, null, () => ({ symbol: '8', confidence: 0.99 })), null);
  const decimal = cases.find(i => i.label === '123,5' && i.angle === 0);
  assert.equal(preview(decimal, 0.97), null);
  for (const item of cases.filter(i => !i.expected)) {
    const result = recognizeCadWriting(item.strokes, item.angle, { physScale: item.zoom, preview: true, predictDigit });
    if (result) {
      assert.equal(item.label, '12,');
      assert.deepEqual(result, { partial: '12,' });
    }
  }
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

test('Long decimal tails follow the writing direction on tablet zoom and never become an extra digit', () => {
  for (const item of cases.filter(i => i.label === '123,5' && i.style === 'canonical' && i.orientation !== 'upright')) {
    const angle = ({ across: 0, oblique: 37 * Math.PI / 180, vertical: -Math.PI / 2 })[item.orientation] ?? item.angle;
    const c = Math.cos(angle), s = Math.sin(angle);
    const strokes = structuredClone(item.strokes);
    const origin = strokes[3].points[0];
    for (const length of [18, 21, 24, 27]) {
      strokes[3].points = [[0, 0], [1, 4], [0, length * 0.57], [-4, length]].map(([x, y]) => ({
        x: origin.x + (x * c - y * s) / item.zoom, y: origin.y + (x * s + y * c) / item.zoom
      }));
      const result = run({ ...item, strokes }, null);
      if (length <= 24) assert.equal(result?.text, '123,5', item.orientation);
      if (result) assert.equal(result.text, '123,5');
      const preview = recognizeCadWriting(strokes, item.angle, { physScale: item.zoom, predictDigit, preview: true });
      if (length === 27) assert.deepEqual(preview, { alternatives: ['123,5'] });
      else assert.equal(preview?.text, '123,5');
      assert.equal(run({ ...item, strokes: strokes.slice(0, -1) }, null), null);
    }
  }
});

test('Up to ten samples reach fine-tuning, with a mean gradient and an advisory duplicate check', () => {
  let profile = null;
  const input = [points.map(p => ({x: p.x * 4, y: p.y * 4}))];
  const project = () => ({ hidden: new Float32Array(48), scores: new Float32Array(11) });
  profile = upsertUserSymbolSample(profile, 'digit_8', input, 'add');
  const first = fineTune(profile, project, []);
  assert.ok(isSimilarDigitSample(profile, 'digit_8', input));
  assert.ok(!isSimilarDigitSample(profile, 'digit_7', input));
  for (let i = 1; i < 11; i++) profile = upsertUserSymbolSample(profile, 'digit_8', input, 'add');
  const saved = sanitizeUserSymbolProfile(JSON.parse(JSON.stringify(profile)));
  assert.equal(saved.symbols.digit_8.samples.length, 10);
  let seen = 0;
  assert.deepEqual(fineTune(saved, () => { seen++; return project(); }, []), first);
  assert.equal(seen, 10);
  assert.equal(fineTune(setUserSymbolMode(saved, 'digit_8', 'replace'), project, []), null);
});
