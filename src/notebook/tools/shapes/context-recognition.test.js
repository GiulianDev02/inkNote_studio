import test from 'node:test';
import assert from 'node:assert/strict';
import { createEqualsMemory } from './recent-equals.js';
import { buildCanonicalSymbolGeometry, recognizeMathSymbolSingleStroke } from './math-greek-recognition.js';
import { buildReleaseCandidateSnapshots, runReleaseRecognitionCore } from './release-recognition-core.js';
import { upsertUserSymbolSample, getDisabledBuiltInSymbolIds } from './user-symbol-profile.js';
import { ensureSpatialIndex } from '../../ink-engine/spatial-index.js';

const line = (x, y, dx, dy) => Array.from({ length: 9 }, (_, i) => ({ x: x + dx * i / 8, y: y + dy * i / 8 }));
const tip = (w = 18, h = 24) => [...line(136, 114, w, h / 2), ...line(136 + w, 114 + h / 2, -w, h / 2).slice(1)];
const ink = points => ({ points, color: '#222', tool: 'pen' });
const zoom = (points, scale) => points.map(p => ({ x: p.x / scale, y: p.y / scale }));

function equals(scale = 1) {
  const box = { id: 'test', text: '=', x: 95, y: 110, color: '#222', isSymbol: true };
  const page = { textBoxes: [box], strokes: [] };
  const memory = createEqualsMemory();
  const top = zoom(line(100, 120, 42, 0), scale);
  const bottom = zoom(line(100, 132, 42, 0), scale);
  memory.remember(page, box, ink(bottom), { strokePoints: bottom, updates: [{ points: top }] }, 100);
  return { page, memory, box };
}

test('a recent text equals accepts a single head or slash once, independently of zoom', () => {
  for (const scale of [1, 2, 3, 4]) {
    for (const [pts, expected] of [[tip(), '⇒'], [line(110, 144, 22, -36), '≠']]) {
      const { memory, page, box } = equals(scale);
      const stroke = ink(zoom(pts, scale));
      memory.retainPage(page);
      const result = memory.take(page, stroke, { scale }, null, 1300);
      assert.equal(result?.symbolText, expected);
      assert.equal(result.previousEquals, box);
      assert.equal(memory.take(page, stroke, { scale }, null, 1350), null);
      assert.equal(box.text, '=');
    }
  }
});

test('expired, edited, moved, undone and foreign equals cannot consume a new stroke', () => {
  for (const change of [
    ({ box }) => { box.text = 'old'; }, ({ box }) => { box.x++; },
    ({ page, box }) => { page.textBoxes = [{ ...box }]; },
    ({ page }) => { page.strokes.push(ink(tip())); },
    ({ page }) => { page.textBoxes.length = 0; },
    ({ memory }) => memory.retainPage({}),
    ({ memory }) => memory.clear()
  ]) {
    const ctx = equals();
    change(ctx);
    assert.equal(ctx.memory.take(ctx.page, ink(tip()), {}, null, 200), null);
  }
  for (const [pageChange, t, pts] of [[true, 200, tip()], [false, 1601, tip()],
    [false, 200, tip().map(p => ({ x: p.x + 140, y: p.y }))], [false, 200, line(156, 100, 0, 40)]]) {
    const { memory, page } = equals();
    assert.equal(memory.take(pageChange ? { ...page } : page, ink(pts), {}, null, t), null);
  }
});

test('a plain chevron cannot become a curly or round bracket even with personal samples', () => {
  const brace = buildCanonicalSymbolGeometry('brace_right', {minX: 0, minY: 0, w: 14, h: 60}).points;
  for (const mode of ['add', 'replace']) {
    const userProfile = upsertUserSymbolSample(null, 'brace_right', [brace], mode);
    const flags = { allowMath: true, hasCalibrated: true, skipSymbolIds: [...getDisabledBuiltInSymbolIds(userProfile)] };
    for (const height of [24, 36, 60]) for (const ratio of [0.2, 0.3, 0.4, 0.5, 0.6, 0.75, 1, 1.2]) {
      for (const side of [-1, 1]) {
        const rawPoints = tip(height * ratio * side, height);
        assert.equal(recognizeMathSymbolSingleStroke(rawPoints), null);
        const res = runReleaseRecognitionCore({rawPoints, flags, userProfile});
        assert.equal(res.matched, false);
      }
    }
    assert.equal(runReleaseRecognitionCore({rawPoints: brace, flags, stage: 'fast'}).matched, false);
    for (const stage of ['all', 'heavy']) {
      const result = runReleaseRecognitionCore({rawPoints: brace, flags, userProfile, stage});
      assert.equal(result.symbolText, '}');
      assert.equal(result.source, 'user_profile');
    }
  }
});

test('writing prefers symbols, CAD prefers a reliable enabled digit and respects disabled categories', () => {
  const rawPoints = buildCanonicalSymbolGeometry('brace_right', {minX: 0, minY: 0, w: 14, h: 60}).points;
  const flags = { allowMath: true, allowNumbers: true, neuralNumbers: true };
  let calls = 0;
  const predictDigit = () => { calls++; return { symbol: '3', confidence: 0.9998 }; };
  const run = (stage = 'all') => runReleaseRecognitionCore({ rawPoints, flags, predictDigit, stage });
  assert.equal(run().symbolText, '}');
  assert.equal(calls, 0);
  flags.cadEnabled = true;
  assert.equal(run('fast').matched, false);
  assert.equal(calls, 0);
  assert.equal(run('heavy').symbolText, '3');
  assert.equal(run().symbolText, '3');
  assert.equal(calls, 2);
  assert.equal(runReleaseRecognitionCore({ rawPoints, flags, predictDigit: () => ({symbol: '3', confidence: 0.75}) }).symbolText, '}');
  flags.allowNumbers = false;
  assert.equal(run().symbolText, '}');
  assert.equal(calls, 2);
});

test('two equally plausible personal symbols keep their original ink', () => {
  const rawPoints = buildCanonicalSymbolGeometry('brace_right', {minX: 0, minY: 0, w: 14, h: 60}).points;
  let userProfile = upsertUserSymbolSample(null, 'brace_right', [rawPoints]);
  userProfile = upsertUserSymbolSample(userProfile, 'paren_right', [rawPoints]);
  const result = runReleaseRecognitionCore({rawPoints, flags: {allowMath: true}, userProfile});
  assert.equal(result.matched, false);
});

test('dense pages use local candidates in original order and do not read far-away ink again', () => {
  const strokes = [ink(line(100, 120, 42, 0)), ...Array.from({ length: 1200 }, () => ink(line(600, 900, 20, 10)))];
  const page = { strokes };
  ensureSpatialIndex(page);
  for (const s of strokes.slice(1)) Object.defineProperty(s, 'points', {
    get() { throw new Error('visited a distant stroke'); }
  });
  const result = buildReleaseCandidateSnapshots(tip(), strokes, {}, page);
  assert.deepEqual(result.candidates.map(c => c.origIndex), [0]);
  assert.equal(result.targetRefs.get(0), strokes[0]);
  const local = Array.from({length: 50}, () => ink(line(130, 120, 12, 0)));
  const nearby = buildReleaseCandidateSnapshots(tip(), local, {}, {strokes: local});
  assert.deepEqual(nearby.candidates.map(c => c.origIndex), Array.from({length: 30}, (_, i) => 20 + i));
});
