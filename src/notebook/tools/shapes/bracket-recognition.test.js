import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCanonicalSymbolGeometry, resamplePath } from './math-greek-recognition.js';
import { runReleaseRecognitionCore } from './release-recognition-core.js';
import { upsertUserSymbolSample, getDisabledBuiltInSymbolIds } from './user-symbol-profile.js';

const ids = ['brace_left', 'brace_right', 'bracket_left', 'bracket_right', 'paren_left', 'paren_right'];
const glyph = id => buildCanonicalSymbolGeometry(id, { minX: 0, minY: 0, w: 18, h: 70 }).points;
const path = (...points) => resamplePath(points.map(([x, y]) => ({ x, y })), 41);
const profiles = [null, ...['add', 'replace'].map(mode =>
  ids.reduce((profile, id) => upsertUserSymbolSample(profile, id, [glyph(id)], mode), null))];

function recognize(rawPoints, userProfile, scale = 1, candidates = []) {
  const flags = {
    allowLines: false, allowMath: true, hasCalibrated: !!userProfile,
    skipSymbolIds: [...getDisabledBuiltInSymbolIds(userProfile)]
  };
  const input = { rawPoints, flags, candidates, recogOpts: { scale } };
  const fast = runReleaseRecognitionCore({ ...input, stage: 'fast' });
  if (userProfile) assert.equal(fast.matched, false);
  return fast.matched ? fast : runReleaseRecognitionCore({ ...input, stage: 'heavy', userProfile });
}

test('brackets retain orientation, short ends and personal matches across zoom and pen direction', () => {
  for (const id of ids) for (const userProfile of profiles) for (const scale of [1, 2, 3, 4]) {
    const points = glyph(id).map(({ x, y }) => ({
      x: (x * 0.985 - y * 0.174) / scale, y: (y * 0.985 + x * 0.174) / scale
    }));
    for (const input of [points, points.slice().reverse()]) {
      const match = recognize(input, userProfile, scale);
      assert.equal(match.kind, id);
      if (userProfile) assert.equal(match.source, 'user_profile');
    }
  }
});

test('narrow parentheses survive the contour check, also in Replace mode', () => {
  for (const id of ['paren_left', 'paren_right']) {
    const narrow = glyph(id).map(({ x, y }) => ({ x: x * 0.47, y }));
    const profile = upsertUserSymbolSample(null, id, [narrow], 'replace');
    for (const input of [narrow, narrow.slice().reverse()]) {
      assert.equal(recognize(input, null).kind, id);
      assert.equal(recognize(input, profile).kind, id);
    }
  }
});

test('one-sided hooks, incomplete corners, bent lines and zigzags stay ink even with Replace', () => {
  const strokes = [
    path([0,0], [0,59], [14,60]),
    path([0,0], [-1,46], [1,55], [7,60], [15,59]),
    path([2,0], [0,24], [7,30], [0,35], [0,60]),
    path([1,0], [6,9], [3,23], [12,32], [3,38], [6,49], [0,60]),
    path([0,0], [8,15], [8,30], [5,46], [2,50], [6,60])
  ];
  for (const userProfile of profiles) for (const stroke of strokes) for (const sign of [-1, 1]) {
    const input = stroke.map(({x, y}) => ({x: x * sign / 3, y: y / 3}));
    assert.equal(recognize(input, userProfile, 3).matched, false);
  }
});

test('Replace requires the personal example and the indicated family, even with an exact sample', () => {
  const corner = path([0,0], [0,59], [14,60]);
  const profile = upsertUserSymbolSample(null, 'paren_left', [corner], 'replace');
  assert.equal(recognize(corner, profile).matched, false);
  assert.equal(recognize(glyph('paren_left'), profile).matched, false);
  assert.equal(recognize(glyph('paren_left'), null).kind, 'paren_left');
});

test('three strokes can form a calibrated bracket but disconnected strokes cannot consume earlier ink', () => {
  for (const gap of [0, 15]) {
    const top = path([20,0], [0,0]);
    const bottom = path([20,70], [0,70]);
    const stem = path([0,70-gap], [0,gap]);
    const userProfile = upsertUserSymbolSample(null, 'bracket_left', [top, bottom, stem], 'replace');
    const candidates = [top, bottom].map((points, origIndex) => ({points, origLen:points.length, origIndex}));
    const original = structuredClone(candidates);
    const result = recognize(stem, userProfile, 1, candidates);
    if (gap) assert.equal(result.matched, false);
    else {
      assert.equal(result.kind, 'bracket_left');
      assert.equal(result.removeTargets.length, 2);
    }
    assert.deepEqual(candidates, original);
  }
});
