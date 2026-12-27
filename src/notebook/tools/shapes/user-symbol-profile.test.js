import test from 'node:test';
import assert from 'node:assert/strict';

import {
  USER_CALIBRATABLE_SYMBOLS,
  createEmptyUserSymbolProfile,
  upsertUserSymbolSample,
  setUserSymbolMode,
  removeUserSymbolSample,
  removeUserSymbol,
  sanitizeUserSymbolProfile,
  getDisabledBuiltInSymbolIds,
  matchUserSymbolProfile
} from './user-symbol-profile.js';
import {
  recognizeMathSymbolSingleStroke,
  buildCanonicalSymbolGeometry
} from './math-greek-recognition.js';
import { buildCanonicalDigitGeometry } from './number-recognition.js';
import {
  isStraightLineLikeFast,
  runReleaseRecognitionCore
} from './release-recognition-core.js';

function makeLeftParen(x0 = 100, y0 = 100, h = 80, w = 22, n = 24) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const y = y0 + t * h;
    const x = x0 + w * (1 - Math.sin(t * Math.PI));
    pts.push({ x, y, pressure: 0.5, timeStamp: i * 10 });
  }
  return pts;
}

function makeLine(x0, y0, x1, y1, n = 20) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    pts.push({
      x: x0 + (x1 - x0) * t,
      y: y0 + (y1 - y0) * t,
      pressure: 0.5,
      timeStamp: i * 10
    });
  }
  return pts;
}

function makeCustomLHook(x0 = 100, y0 = 100, size = 60) {
  return [
    ...makeLine(x0, y0, x0, y0 + size, 12),
    ...makeLine(x0, y0 + size, x0 + size * 0.75, y0 + size, 10).slice(1)
  ];
}

function makeBetaTwoStroke(x0 = 100, y0 = 100) {
  const stem = makeLine(x0, y0, x0, y0 + 80, 14);
  const bellies = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    bellies.push({
      x: x0 + Math.sin(t * Math.PI) * 28,
      y: y0 + 4 + t * 34,
      pressure: 0.5
    });
  }
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    bellies.push({
      x: x0 + Math.sin(t * Math.PI) * 34,
      y: y0 + 38 + t * 32,
      pressure: 0.5
    });
  }
  return [stem, bellies];
}

test('catalog contains 17 Greek letters, 12 math symbols, and 10 digits', () => {
  const greek = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'greek');
  const math = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'math');
  const numbers = USER_CALIBRATABLE_SYMBOLS.filter((s) => s.category === 'number');
  assert.equal(greek.length, 17);
  assert.equal(math.length, 12);
  assert.equal(numbers.length, 10);
  assert.ok(math.some((s) => s.id === 'implication_arrow' && s.symbol === '⇒'));
  for (const sym of USER_CALIBRATABLE_SYMBOLS) {
    const bbox = { minX: 10, minY: 10, maxX: 70, maxY: 80, w: 60, h: 70 };
    const geom = sym.category === 'number'
      ? buildCanonicalDigitGeometry(sym.id, bbox)
      : buildCanonicalSymbolGeometry(sym.id, bbox);
    assert.ok(geom && Array.isArray(geom.points) && geom.points.length >= 2, `canonical geometry missing for ${sym.id}`);
  }
});

test('upsert, mode toggle, sample delete, symbol delete, and sanitize keep max 4 samples', () => {
  let profile = createEmptyUserSymbolProfile();
  const sample = [makeCustomLHook(20, 20, 50)];
  profile = upsertUserSymbolSample(profile, 'paren_left', sample, 'add');
  profile = upsertUserSymbolSample(profile, 'paren_left', sample);
  profile = upsertUserSymbolSample(profile, 'paren_left', sample);
  profile = upsertUserSymbolSample(profile, 'paren_left', sample);
  assert.equal(profile.symbols.paren_left.samples.length, 4);

  // A 5th upsert rolls out the oldest entry and preserves the cap of 4
  const sample5 = [makeCustomLHook(40, 40, 60)];
  const before = profile.symbols.paren_left.samples[1];
  profile = upsertUserSymbolSample(profile, 'paren_left', sample5);
  assert.equal(profile.symbols.paren_left.samples.length, 4);
  assert.deepEqual(profile.symbols.paren_left.samples[0], before);

  // Sanitize also clamps lists longer than 4
  const overfilled = sanitizeUserSymbolProfile({
    version: 1,
    symbols: {
      paren_left: {
        mode: 'add',
        samples: [...profile.symbols.paren_left.samples, profile.symbols.paren_left.samples[0]]
      }
    }
  });
  assert.equal(overfilled.symbols.paren_left.samples.length, 4);

  profile = setUserSymbolMode(profile, 'paren_left', 'replace');
  assert.equal(profile.symbols.paren_left.mode, 'replace');
  assert.ok(getDisabledBuiltInSymbolIds(profile, { allowMath: true, allowGreek: false }).has('paren_left'));
  assert.equal(getDisabledBuiltInSymbolIds(profile, { allowMath: false, allowGreek: true }).size, 0);

  profile = removeUserSymbolSample(profile, 'paren_left', 0);
  assert.equal(profile.symbols.paren_left.samples.length, 3);

  const sanitized = sanitizeUserSymbolProfile({
    version: 1,
    symbols: {
      paren_left: profile.symbols.paren_left,
      unknown_id: { mode: 'replace', samples: [] }
    }
  });
  assert.ok(sanitized.symbols.paren_left);
  assert.equal(sanitized.symbols.unknown_id, undefined);

  profile = removeUserSymbol(profile, 'paren_left');
  assert.equal(profile.symbols.paren_left, undefined);
});

test('replace mode skips built-in math recognizer for paren_left and rejects unrelated strokes', () => {
  const paren = makeLeftParen(100, 100, 80, 20);
  assert.equal(recognizeMathSymbolSingleStroke(paren)?.id, 'paren_left');

  let profile = createEmptyUserSymbolProfile();
  profile = upsertUserSymbolSample(profile, 'paren_left', [makeCustomLHook(10, 10, 60)], 'replace');

  const disabled = getDisabledBuiltInSymbolIds(profile, { allowMath: true, allowGreek: true });
  assert.notEqual(recognizeMathSymbolSingleStroke(paren, { skipSymbolIds: disabled })?.id, 'paren_left');
  assert.equal(recognizeMathSymbolSingleStroke(paren, { skipSymbolIds: ['paren_left', 'brace_left'] }), null);

  const matchedCustom = matchUserSymbolProfile(makeCustomLHook(200, 160, 72), [], profile, {
    allowMath: true,
    allowGreek: false
  });
  assert.equal(matchedCustom?.id, 'paren_left');

  // The old curved paren should NOT match the custom L-hook sample
  const rejectedParen = matchUserSymbolProfile(paren, [], profile, {
    allowMath: true,
    allowGreek: false
  });
  assert.equal(rejectedParen, null);
});

test('multi-stroke calibrated beta matches and collapses to canonical geometry', () => {
  const [stem, bellies] = makeBetaTwoStroke(100, 100);
  let profile = createEmptyUserSymbolProfile();
  profile = upsertUserSymbolSample(profile, 'beta', [stem, bellies], 'add');

  const [stem2, bellies2] = makeBetaTwoStroke(260, 140);
  const res = runReleaseRecognitionCore({
    rawPoints: bellies2,
    candidates: [{ origIndex: 5, origLen: stem2.length, points: stem2 }],
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: true, hasCalibrated: true, hasMultiStrokeCalibrated: true },
    userProfile: profile,
    stage: 'heavy'
  });

  assert.equal(res.matched, true);
  assert.equal(res.kind, 'beta');
  assert.equal(res.source, 'user_profile');
  assert.ok(Array.isArray(res.removeTargets) && res.removeTargets.length === 1);
  assert.equal(res.removeTargets[0].origIndex, 5);
});

test('implication arrow ⇒ is classified under allowMath (not arrow-only)', () => {
  const barA = makeLine(100, 100, 160, 100);
  const barB = makeLine(100, 118, 160, 118);
  const head = [
    ...makeLine(146, 92, 174, 109, 10),
    ...makeLine(174, 109, 146, 126, 10).slice(1)
  ];
  const cands = [
    { origIndex: 0, origLen: barA.length, points: barA },
    { origIndex: 1, origLen: barB.length, points: barB }
  ];

  const withArrowOnly = runReleaseRecognitionCore({
    rawPoints: head,
    candidates: cands,
    flags: { allowLines: false, allowArrow: true, allowMath: false, allowGreek: false }
  });
  assert.notEqual(withArrowOnly.kind, 'implication_arrow');

  const withMath = runReleaseRecognitionCore({
    rawPoints: head,
    candidates: cands,
    flags: { allowLines: false, allowArrow: false, allowMath: true, allowGreek: false }
  });
  assert.equal(withMath.matched, true);
  assert.equal(withMath.kind, 'implication_arrow');
});

test('isStraightLineLikeFast separates straight segments from curves', () => {
  assert.equal(isStraightLineLikeFast(makeLine(0, 0, 100, 10)), true);
  assert.equal(isStraightLineLikeFast(makeLeftParen(0, 0, 80, 22)), false);
});
