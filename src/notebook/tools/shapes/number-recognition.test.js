import test from 'node:test';
import assert from 'node:assert/strict';

import {
  recognizeNumberSingleStroke,
  recognizeNumberMultiStroke,
  buildCanonicalDigitGeometry
} from './number-recognition.js';
import { runReleaseRecognitionCore } from './release-recognition-core.js';
import {
  createEmptyUserSymbolProfile,
  upsertUserSymbolSample,
  getDisabledBuiltInSymbolIds
} from './user-symbol-profile.js';

function linePts(x0, y0, x1, y1, n = 10) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, pressure: 0.5, timeStamp: i * 10 });
  }
  return out;
}

function poly(verts, perSeg = 10) {
  const out = [];
  for (let i = 0; i < verts.length - 1; i++) {
    const seg = linePts(verts[i][0], verts[i][1], verts[i + 1][0], verts[i + 1][1], perSeg);
    if (i > 0) seg.shift();
    out.push(...seg);
  }
  return out.map((p, idx) => ({ ...p, timeStamp: idx * 8 }));
}

function arc(cx, cy, rx, ry, a0, a1, n = 24) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * (i / n);
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, pressure: 0.5, timeStamp: i * 8 });
  }
  return out;
}

function makeDigit(d, x0 = 100, y0 = 100, w = 44, h = 72) {
  const map = ([u, v]) => [x0 + u * w, y0 + v * h];
  const mapArc = (cx, cy, rx, ry, a0, a1, n = 20) =>
    arc(x0 + cx * w, y0 + cy * h, rx * w, ry * h, a0, a1, n);

  switch (d) {
    case '0':
      return mapArc(0.5, 0.5, 0.44, 0.48, -Math.PI * 0.5, -Math.PI * 2.5, 36);
    case '1':
      return poly([map([0.2, 0.28]), map([0.55, 0.02]), map([0.55, 0.98])], 12);
    case '2':
      return [
        ...mapArc(0.5, 0.26, 0.36, 0.24, Math.PI * 1.1, Math.PI * -0.05, 16),
        ...poly([map([0.86, 0.26]), map([0.1, 0.96]), map([0.94, 0.96])], 12).slice(1)
      ];
    case '3':
      return [
        ...mapArc(0.47, 0.25, 0.38, 0.23, Math.PI * 1.15, Math.PI * 0.45, 14),
        ...mapArc(0.48, 0.74, 0.40, 0.24, Math.PI * -0.45, Math.PI * 0.88, 16)
      ];
    case '4':
      return poly([map([0.68, 0.98]), map([0.68, 0.04]), map([0.06, 0.68]), map([0.95, 0.68])], 10);
    case '5':
      return [
        ...poly([map([0.88, 0.04]), map([0.20, 0.04]), map([0.15, 0.44])], 10),
        ...mapArc(0.48, 0.70, 0.40, 0.28, Math.PI * -0.68, Math.PI * 0.85, 18).slice(1)
      ];
    case '6':
      return [
        ...poly([map([0.74, 0.05]), map([0.42, 0.16]), map([0.18, 0.40]), map([0.12, 0.68])], 8),
        ...mapArc(0.50, 0.71, 0.38, 0.27, Math.PI * 0.95, Math.PI * -0.95, 22).slice(1)
      ];
    case '7':
      return poly([map([0.08, 0.05]), map([0.92, 0.05]), map([0.34, 0.97])], 12);
    case '8':
      return [
        ...mapArc(0.50, 0.24, 0.34, 0.22, -Math.PI * 0.5, -Math.PI * 1.48, 14),
        ...mapArc(0.50, 0.74, 0.40, 0.24, -Math.PI * 0.48, Math.PI * 1.45, 18),
        ...mapArc(0.50, 0.24, 0.34, 0.22, Math.PI * 0.45, -Math.PI * 0.5, 14)
      ];
    case '9':
      return [
        ...mapArc(0.50, 0.28, 0.36, 0.26, 0, -Math.PI * 2, 22),
        ...poly([map([0.86, 0.28]), map([0.80, 0.78]), map([0.62, 0.98])], 10).slice(1)
      ];
    default:
      throw new Error(`Unknown digit ${d}`);
  }
}

test('recognizeNumberSingleStroke recognizes all digits 0-9', () => {
  for (const d of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
    const pts = makeDigit(d);
    const res = recognizeNumberSingleStroke(pts);
    assert.ok(res, `Expected digit ${d} to be recognized`);
    assert.equal(res.symbol, d, `Expected symbol ${d}, got ${res.symbol} (${res.id})`);
    assert.equal(res.id, `digit_${d}`);
    assert.ok(res.points.length >= 2);
  }
});

test('recognizeNumberMultiStroke recognizes 2-stroke 4, 5, and barred 7', () => {
  // 4: L stroke + vertical stem
  const fourL = poly([[124, 102], [104, 148], [150, 148]], 10);
  const fourStem = linePts(134, 102, 134, 174, 12);
  const res4 = recognizeNumberMultiStroke(fourStem, [{ points: fourL }]);
  assert.ok(res4, 'Expected 2-stroke 4');
  assert.equal(res4.id, 'digit_4_2stroke');
  assert.equal(res4.icon, '4');
  assert.equal(res4.updates.length, 1);

  // 5: body + top bar
  const fiveBody = [
    ...poly([[112, 104], [108, 134]], 8),
    ...arc(124, 152, 18, 20, Math.PI * -0.68, Math.PI * 0.85, 18).slice(1)
  ];
  const fiveTop = linePts(110, 104, 144, 104, 10);
  const res5 = recognizeNumberMultiStroke(fiveTop, [{ points: fiveBody }]);
  assert.ok(res5, 'Expected 2-stroke 5');
  assert.equal(res5.id, 'digit_5_2stroke');
  assert.equal(res5.icon, '5');
  assert.equal(res5.updates.length, 1);

  // 7: base 7 + crossbar
  const sevenBase = makeDigit('7', 100, 100, 44, 72);
  const sevenBar = linePts(114, 136, 138, 136, 10);
  const res7 = recognizeNumberMultiStroke(sevenBar, [{ points: sevenBase }]);
  assert.ok(res7, 'Expected 2-stroke barred 7');
  assert.equal(res7.id, 'digit_7_2stroke');
  assert.equal(res7.icon, '7');
  assert.equal(res7.updates.length, 1);
});

test('skipSymbolIds suppresses built-in digit recognition in replace mode', () => {
  const twoPts = makeDigit('2');
  assert.equal(recognizeNumberSingleStroke(twoPts, { skipSymbolIds: ['digit_2'] }), null);

  let profile = createEmptyUserSymbolProfile();
  profile = upsertUserSymbolSample(profile, 'digit_2', [twoPts], 'replace');
  const disabled = getDisabledBuiltInSymbolIds(profile, { allowMath: false, allowGreek: false, allowNumbers: true });
  assert.ok(disabled.has('digit_2'));
});

test('straight lines stay lines when allowLines=true and become 1 only when allowLines=false', () => {
  const shortVert = linePts(100, 100, 100, 180, 16);
  const shortWithLines = runReleaseRecognitionCore({
    rawPoints: shortVert,
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: true }
  });
  assert.equal(shortWithLines.matched, false);

  const vert = linePts(100, 100, 100, 240, 20);
  const withLines = runReleaseRecognitionCore({
    rawPoints: vert,
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: true }
  });
  assert.equal(withLines.matched, true);
  assert.equal(withLines.kind, 'line');

  const noLines = runReleaseRecognitionCore({
    rawPoints: vert,
    flags: { allowLines: false, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: true }
  });
  assert.equal(noLines.matched, true);
  assert.equal(noLines.kind, 'digit_1');
  assert.equal(noLines.symbolText, '1');
});

test('runReleaseRecognitionCore respects allowNumbers flag and prioritizes 2-stroke barred 7 over horizontal line', () => {
  const twoPts = makeDigit('2');
  const off = runReleaseRecognitionCore({
    rawPoints: twoPts,
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: false }
  });
  assert.equal(off.matched, false);

  const on = runReleaseRecognitionCore({
    rawPoints: twoPts,
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: true },
    stage: 'heavy'
  });
  assert.equal(on.matched, true);
  assert.equal(on.kind, 'digit_2');
  assert.equal(on.symbolText, '2');
  assert.equal(on.symbolCategory, 'number');

  // Barred 7 crossbar drawn in stage: 'fast' should complete digit_7_2stroke instead of snapping to a horizontal line
  const sevenBase = makeDigit('7', 100, 100, 44, 72);
  const sevenBar = linePts(114, 136, 138, 136, 10);
  const fastSeven = runReleaseRecognitionCore({
    rawPoints: sevenBar,
    candidates: [{ origIndex: 0, origLen: sevenBase.length, points: sevenBase }],
    flags: { allowLines: true, allowArrow: false, allowMath: false, allowGreek: false, allowNumbers: true },
    stage: 'fast'
  });
  assert.equal(fastSeven.matched, true);
  assert.equal(fastSeven.kind, 'digit_7_2stroke');
  assert.equal(fastSeven.symbolText, '7');
});

test('buildCanonicalDigitGeometry returns valid geometry for all 13 digit ids', () => {
  const bbox = { minX: 10, minY: 20, maxX: 50, maxY: 90, w: 40, h: 70 };
  for (const id of [
    'digit_0', 'digit_1', 'digit_2', 'digit_3', 'digit_4', 'digit_4_2stroke',
    'digit_5', 'digit_5_2stroke', 'digit_6', 'digit_7', 'digit_7_2stroke',
    'digit_8', 'digit_9'
  ]) {
    const geom = buildCanonicalDigitGeometry(id, bbox);
    assert.ok(geom && Array.isArray(geom.points) && geom.points.length >= 2, `Missing geometry for ${id}`);
  }
});
