import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReleaseCandidateSnapshots,
  runReleaseRecognitionCore
} from './release-recognition-core.js';

function sampleLine(x0, y0, x1, y1, count = 12) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    pts.push({
      x: x0 + (x1 - x0) * t,
      y: y0 + (y1 - y0) * t,
      pressure: 0.5,
      timeStamp: i * 8
    });
  }
  return pts;
}

function sampleVShape(pStart, tip, pEnd, perWing = 4) {
  const w1 = sampleLine(pStart.x, pStart.y, tip.x, tip.y, perWing);
  const w2 = sampleLine(tip.x, tip.y, pEnd.x, pEnd.y, perWing).slice(1);
  return [...w1, ...w2].map((p, idx) => ({ ...p, timeStamp: idx * 8 }));
}

function sampleAlphaLoop(cx, cy, r = 18) {
  const pts = [];
  const total = 36;
  for (let i = 0; i <= total; i++) {
    const t = i / total;
    let x;
    let y;
    if (t < 0.72) {
      const ang = -0.35 + (t / 0.72) * Math.PI * 1.9;
      x = cx + r * 0.9 * Math.cos(ang);
      y = cy + r * 0.65 * Math.sin(ang);
    } else {
      const u = (t - 0.72) / 0.28;
      x = cx + r * 0.85 * (1 - 0.1 * u);
      y = cy - r * 0.4 + r * 1.05 * u;
    }
    pts.push({ x, y, pressure: 0.5, timeStamp: i * 8 });
  }
  return pts;
}

test('buildReleaseCandidateSnapshots keeps tail-30 ordering and prepends older overlapping strokes', () => {
  const strokes = [];
  // Stroke 0: vecchio asse orizzontale lontano dalla coda degli ultimi 30, ma che interseca lo stroke corrente
  strokes.push({
    points: sampleLine(100, 300, 320, 300, 16),
    postBaked: true
  });
  // Stroke 1..35: 35 stroke lontani altrove
  for (let i = 1; i <= 35; i++) {
    strokes.push({
      points: sampleLine(500, 100 + i * 15, 560, 100 + i * 15, 6),
      postBaked: true
    });
  }
  // Punta > disegnata alla fine dell'asse allo stroke 0
  const tipPts = sampleVShape({ x: 302, y: 288 }, { x: 320, y: 300 }, { x: 302, y: 312 });

  const { candidates, targetRefs } = buildReleaseCandidateSnapshots(tipPts, strokes, {
    platform: 'desktop',
    scale: 1.0
  });

  // Deve includere lo stroke 0 (bbox intersecata) + esattamente gli ultimi 30 (indici 6..35)
  assert.equal(candidates.length, 31);
  assert.equal(candidates[0].origIndex, 0);
  assert.equal(candidates[0].origLen, 17);
  assert.equal(candidates[1].origIndex, 6);
  assert.equal(candidates[candidates.length - 1].origIndex, 35);
  assert.equal(targetRefs.get(0), strokes[0]);
});

test('runReleaseRecognitionCore maps 2-stroke arrow updates back to origIndex and origLen', () => {
  const oldAxis = {
    points: sampleLine(100, 300, 320, 300, 16),
    postBaked: true
  };
  const strokes = [oldAxis];
  for (let i = 1; i <= 32; i++) {
    strokes.push({
      points: sampleLine(500, 100 + i * 12, 540, 100 + i * 12, 5),
      postBaked: true
    });
  }
  const tipPts = sampleVShape({ x: 302, y: 288 }, { x: 320, y: 300 }, { x: 302, y: 312 });

  const { candidates } = buildReleaseCandidateSnapshots(tipPts, strokes, {
    platform: 'desktop',
    scale: 1.0
  });

  const res = runReleaseRecognitionCore({
    rawPoints: tipPts,
    recogOpts: { platform: 'desktop', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates
  });

  assert.equal(res.matched, true);
  assert.equal(res.kind, 'arrow_2stroke');
  assert.equal(res.updates.length, 1);
  assert.equal(res.updates[0].origIndex, 0);
  assert.equal(res.updates[0].origLen, oldAxis.points.length);
  assert.ok(Array.isArray(res.strokePoints) && res.strokePoints.length >= 3);
});

test('runReleaseRecognitionCore detects single-stroke straight arrow with extra head', () => {
  // Asta orizzontale + ritorno aletta su + giù
  const shaft = sampleLine(100, 200, 260, 200, 16);
  const w1 = sampleLine(260, 200, 240, 186, 5).slice(1);
  const w2 = sampleLine(240, 186, 260, 200, 4).slice(1);
  const w3 = sampleLine(260, 200, 240, 214, 5).slice(1);
  const pts = [...shaft, ...w1, ...w2, ...w3].map((p, idx) => ({ ...p, timeStamp: idx * 8 }));

  const res = runReleaseRecognitionCore({
    rawPoints: pts,
    recogOpts: { platform: 'desktop', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: []
  });

  assert.equal(res.matched, true);
  assert.equal(res.kind, 'arrow_1stroke');
  assert.ok(Array.isArray(res.extraHeads) && res.extraHeads.length === 1);
});

test('runReleaseRecognitionCore respects flags and prevents t / alpha / 7 false positives when Greek is disabled', () => {
  // 1. Numero "7" non deve diventare "[" o "]"
  const topBar = sampleLine(100, 100, 150, 100, 6);
  const diagDown = sampleLine(150, 100, 120, 180, 10).slice(1);
  const sevenPts = [...topBar, ...diagDown].map((p, idx) => ({ ...p, timeStamp: idx * 8 }));

  const res7 = runReleaseRecognitionCore({
    rawPoints: sevenPts,
    recogOpts: { platform: 'desktop', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: []
  });
  assert.equal(res7.matched, false);

  // 2. "t" a due tratti non deve diventare freccia
  const tStem = { points: sampleLine(200, 100, 200, 165, 10) };
  const tBar = sampleLine(184, 118, 216, 118, 8);
  const { candidates: tCands } = buildReleaseCandidateSnapshots(tBar, [tStem], {
    platform: 'desktop',
    scale: 1.0
  });
  const resT = runReleaseRecognitionCore({
    rawPoints: tBar,
    recogOpts: { platform: 'desktop', scale: 1.0 },
    flags: { allowLines: false, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: tCands
  });
  assert.equal(resT.matched, false);

  // 3. "α" a mano con allowGreek=false non deve diventare freccia né altro simbolo
  const alphaPts = sampleAlphaLoop(300, 240, 20);
  const resAlpha = runReleaseRecognitionCore({
    rawPoints: alphaPts,
    recogOpts: { platform: 'desktop', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: []
  });
  assert.equal(resAlpha.matched, false);
});

test('runReleaseRecognitionCore preserves iPad 120Hz [ ] serifs and ∫ curves instead of clipping to straight lines', () => {
  // Parentesi quadra alta su iPad con campioni fitti e serifs corti (~11px) che prima venivano tagliati come micro-ganci
  const denseBracket = [
    ...sampleLine(111, 100, 100, 100, 8),
    ...sampleLine(100, 100, 100, 210, 48).slice(1),
    ...sampleLine(100, 210, 111, 210, 8).slice(1)
  ].map((p, idx) => ({ ...p, pressure: 0.35, timeStamp: idx * 4 }));

  const resSq = runReleaseRecognitionCore({
    rawPoints: denseBracket,
    recogOpts: { platform: 'ios', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: []
  });
  assert.equal(resSq.matched, true);
  assert.equal(resSq.kind, 'bracket_left');

  // Integrale alto su iPad (~100px) non deve essere convertito in linea dritta
  const integralPts = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const x = 220 + (0.5 - t) * 14 - Math.sin(Math.PI * 2 * t) * 5.2;
    const y = 100 + t * 100;
    integralPts.push({ x, y, pressure: 0.35, timeStamp: i * 4 });
  }
  const resInt = runReleaseRecognitionCore({
    rawPoints: integralPts,
    recogOpts: { platform: 'ios', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: []
  });
  assert.equal(resInt.matched, true);
  assert.equal(resInt.kind, 'integral');
});

test('runReleaseRecognitionCore handles =, then > upgrading to ⇒ AND =, then / upgrading to ≠ + ≈ + zoom parity', () => {
  const bar1 = { points: sampleLine(100, 120, 142, 120, 10), postBaked: false };
  const bar2Raw = sampleLine(100, 132, 142, 132, 10);

  // Passo 1: seconda barra forma `=`
  const { candidates: eqCands } = buildReleaseCandidateSnapshots(bar2Raw, [bar1], {
    platform: 'ios',
    scale: 1.0
  });
  const resEq = runReleaseRecognitionCore({
    rawPoints: bar2Raw,
    recogOpts: { platform: 'ios', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: eqCands
  });
  assert.equal(resEq.matched, true);
  assert.equal(resEq.kind, 'equals_2stroke');
  assert.equal(resEq.updates.length, 1);

  const snappedStrokes = [
    { points: resEq.updates[0].points, postBaked: true, isShape: true },
    { points: resEq.strokePoints, postBaked: true, isShape: true }
  ];

  // Passo 2A: `>` dopo `=` si trasforma in `⇒`
  const chevronPts = sampleVShape({ x: 136, y: 114 }, { x: 154, y: 126 }, { x: 136, y: 138 });
  const { candidates: impCands } = buildReleaseCandidateSnapshots(chevronPts, snappedStrokes, {
    platform: 'ios',
    scale: 1.0
  });
  const resImp = runReleaseRecognitionCore({
    rawPoints: chevronPts,
    recogOpts: { platform: 'ios', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: impCands
  });
  assert.equal(resImp.matched, true);
  assert.equal(resImp.kind, 'implication_arrow');

  // Passo 2B: `/` dopo `=` si trasforma in `≠`
  const slashPts = sampleLine(110, 144, 132, 108, 10);
  const { candidates: neqCands } = buildReleaseCandidateSnapshots(slashPts, snappedStrokes, {
    platform: 'ios',
    scale: 1.0
  });
  const resNeq = runReleaseRecognitionCore({
    rawPoints: slashPts,
    recogOpts: { platform: 'ios', scale: 1.0 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: neqCands
  });
  assert.equal(resNeq.matched, true);
  assert.equal(resNeq.kind, 'not_equal_3stroke');
  assert.equal(resNeq.updates.length, 2);

  // Passo 3: `≈` a zoom 2.5x
  const wave = (y0) => Array.from({ length: 25 }, (_, i) => {
    const t = i / 24;
    return { x: 200 + t * 18, y: y0 - Math.sin(Math.PI * 2 * t) * 1.6, pressure: 0.4, timeStamp: i * 8 };
  });
  const w1 = { points: wave(150), postBaked: false };
  const w2 = wave(156);
  const { candidates: approxCands } = buildReleaseCandidateSnapshots(w2, [w1], {
    platform: 'ios',
    scale: 2.5
  });
  const resApprox = runReleaseRecognitionCore({
    rawPoints: w2,
    recogOpts: { platform: 'ios', scale: 2.5 },
    flags: { allowLines: true, allowArrow: true, allowMath: true, allowGreek: false },
    candidates: approxCands
  });
  assert.equal(resApprox.matched, true);
  assert.equal(resApprox.kind, 'approx_2stroke');
});

