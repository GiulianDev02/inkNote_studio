import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildStraightLinePoints } from '../shapes/line-snap.js';
import { buildCanonicalDigitGeometry } from '../shapes/number-recognition.js';
import {
  cachedDimensionLayouts, cadInputDelay, continuesCadInput, continuesCadWriting, recognizeCadWriting,
  normalizeUprightAngle,
  isStraightLineStroke,
  findCandidateLineForAnnotation,
  computeStrokeBBox,
  rotatePointsAround,
  recognizeCadNumberSequence,
  resizeLineStrokeToLength,
  computeDimensionLineGeometry,
  normalizeCadDimOffset,
  resolvePageDimensionLayouts,
  hitTestDimensionLine,
  computeDraggedDimensionOffset
} from './cad-dimensioning.js';

import {
  beginCadPreview, endCadPreview, drawSelectedCadDimensions, drawCadDimensionsForPage
} from './cad-dimension-renderer.js';
import { packStroke, unpackStroke } from '../../../shared/persistence/serialization.js';
import { createEmptyUserSymbolProfile, upsertUserSymbolSample } from '../shapes/user-symbol-profile.js';
import { cadUnitsToPx, formatCadLength, pxToCadUnits } from './cad-scale.js';

function makeLine(x1, y1, x2, y2, extra = {}) {
  return {
    tool: 'pen',
    size: 3,
    isShape: true,
    smoothing: 0,
    points: buildStraightLinePoints({ x: x1, y: y1 }, { x: x2, y: y2 }),
    ...extra
  };
}

function makeDigitStroke(digitId, bbox, angleRad = 0, pivot = null) {
  const geom = buildCanonicalDigitGeometry(digitId, bbox);
  let pts = geom.points;
  if (angleRad !== 0) {
    const cx = pivot ? pivot.x : (bbox.minX + bbox.maxX) / 2;
    const cy = pivot ? pivot.y : (bbox.minY + bbox.maxY) / 2;
    pts = rotatePointsAround(pts, cx, cy, angleRad);
  }
  return { tool: 'pen', size: 2.5, points: pts };
}

function makeDotStroke(x, y) {
  return {
    tool: 'pen',
    size: 2.5,
    points: [
      { x, y, pressure: 0.5 },
      { x: x + 1, y: y + 3, pressure: 0.5 },
      { x: x - 1, y: y + 6, pressure: 0.5 }
    ]
  };
}

describe('cad-dimensioning', () => {
  it('normalizes angles into readable (-PI/2, PI/2] range', () => {
    assert.ok(Math.abs(normalizeUprightAngle(0)) < 1e-6);
    assert.ok(Math.abs(normalizeUprightAngle(Math.PI)) < 1e-6);
    assert.ok(Math.abs(normalizeUprightAngle(-Math.PI)) < 1e-6);
    assert.ok(Math.abs(normalizeUprightAngle(Math.PI * 0.75) + Math.PI * 0.25) < 1e-6);
    assert.ok(Math.abs(normalizeUprightAngle(-Math.PI * 0.75) - Math.PI * 0.25) < 1e-6);
  });

  it('detects straight line strokes and rejects freehand/closed shapes', () => {
    const hLine = makeLine(100, 200, 320, 200);
    assert.equal(isStraightLineStroke(hLine), true);

    const twoPt = { tool: 'pen', points: [{ x: 0, y: 0 }, { x: 100, y: 50 }] };
    assert.equal(isStraightLineStroke(twoPt), true);

    const highlighter = makeLine(100, 200, 320, 200, { tool: 'highlighter' });
    assert.equal(isStraightLineStroke(highlighter), false);

    const shortSeg = makeLine(10, 10, 18, 10);
    assert.equal(isStraightLineStroke(shortSeg), false);

    const closedBox = {
      tool: 'pen',
      isShape: true,
      points: [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }, { x: 0, y: 0 }
      ]
    };
    assert.equal(isStraightLineStroke(closedBox), false);

    const curved = {
      tool: 'pen',
      isShape: true,
      points: [
        { x: 0, y: 0 }, { x: 50, y: 35 }, { x: 100, y: 0 }
      ]
    };
    assert.equal(isStraightLineStroke(curved), false);
  });

  it('prefers the straight line closest to the annotation midpoint and rejects far/end annotations', () => {
    const lineA = makeLine(100, 200, 340, 200);
    const lineB = makeLine(100, 340, 340, 340);

    const midAnnot = { minX: 205, maxX: 235, minY: 162, maxY: 192, w: 30, h: 30, cx: 220, cy: 177, diag: 42.4 };
    const hit = findCandidateLineForAnnotation([lineA, lineB], midAnnot);
    assert.ok(hit);
    assert.equal(hit.stroke, lineA);
    assert.ok(Math.abs(hit.t - 0.5) < 0.05);

    const farAnnot = { minX: 200, maxX: 230, minY: 20, maxY: 50, w: 30, h: 30, cx: 215, cy: 35, diag: 42.4 };
    assert.equal(findCandidateLineForAnnotation([lineA, lineB], farAnnot), null);

    const pastEndAnnot = { minX: 390, maxX: 420, minY: 162, maxY: 192, w: 30, h: 30, cx: 405, cy: 177, diag: 42.4 };
    assert.equal(findCandidateLineForAnnotation([lineA], pastEndAnnot), null);
  });

  it('recognizes single-digit, straight vertical 1, and multi-digit decimal sequences along horizontal lines', () => {
    const d5 = makeDigitStroke('digit_5', { minX: 200, minY: 140, maxX: 222, maxY: 174, w: 22, h: 34 });
    const res5 = recognizeCadNumberSequence([d5], 0);
    assert.ok(res5);
    assert.equal(res5.value, 5);
    assert.equal(res5.glyphCount, 1);

    const straightOne = {
      tool: 'pen',
      points: [
        { x: 200, y: 140 }, { x: 200, y: 148 }, { x: 200, y: 157 }, { x: 200, y: 166 }, { x: 200, y: 174 }
      ]
    };
    const res1 = recognizeCadNumberSequence([straightOne], 0);
    assert.ok(res1);
    assert.equal(res1.value, 1);

    const d4 = makeDigitStroke('digit_4', { minX: 180, minY: 140, maxX: 202, maxY: 174, w: 22, h: 34 });
    const comma = makeDotStroke(210, 169);
    const d5b = makeDigitStroke('digit_5', { minX: 218, minY: 140, maxX: 240, maxY: 174, w: 22, h: 34 });
    const d0 = makeDigitStroke('digit_0', { minX: 246, minY: 140, maxX: 268, maxY: 174, w: 22, h: 34 });
    const resDec = recognizeCadNumberSequence([d4, comma, d5b, d0], 0);
    assert.ok(resDec);
    assert.equal(resDec.text, '4,50');
    assert.equal(resDec.value, 4.5);
    assert.equal(resDec.glyphCount, 3);
  });

  it('recognizes multi-digit numbers rotated along a 45-degree diagonal line and rejects misaligned baselines', () => {
    const angle = Math.PI / 4; // 45°
    const pivot = { x: 220, y: 170 };
    const d1 = makeDigitStroke('digit_1', { minX: 192, minY: 150, maxX: 212, maxY: 184, w: 20, h: 34 }, angle, pivot);
    const d2 = makeDigitStroke('digit_2', { minX: 220, minY: 150, maxX: 242, maxY: 184, w: 22, h: 34 }, angle, pivot);

    const resDiag = recognizeCadNumberSequence([d1, d2], angle);
    assert.ok(resDiag);
    assert.equal(resDiag.value, 12);

    // Scarta quando la sequenza è scritta con pendenza molto diversa dalla linea target
    const dA = makeDigitStroke('digit_2', { minX: 180, minY: 120, maxX: 202, maxY: 154, w: 22, h: 34 });
    const dB = makeDigitStroke('digit_3', { minX: 216, minY: 170, maxX: 238, maxY: 204, w: 22, h: 34 });
    assert.equal(recognizeCadNumberSequence([dA, dB], 0), null);
  });

  it('recognizes 2-stroke barred 7 written near a line', () => {
    const base7 = {
      tool: 'pen',
      points: [
        { x: 180, y: 140 }, { x: 192, y: 140 }, { x: 204, y: 140 },
        { x: 198, y: 152 }, { x: 192, y: 164 }, { x: 186, y: 176 }
      ]
    };
    const bar7 = {
      tool: 'pen',
      points: [
        { x: 184, y: 158 }, { x: 193, y: 158 }, { x: 203, y: 158 }
      ]
    };
    const res7 = recognizeCadNumberSequence([base7, bar7], 0);
    assert.ok(res7);
    assert.equal(res7.value, 7);
    assert.equal(res7.glyphCount, 1);
  });

  it('resizes a straight line keeping start anchor and computes upright dimension geometry', () => {
    const line = makeLine(100, 150, 220, 150);
    const resized = resizeLineStrokeToLength(line, 189, { anchor: 'start' });
    assert.ok(resized);
    assert.ok(Math.abs(resized.oldLengthPx - 120) < 0.01);
    const p0 = resized.newPoints[0];
    const p1 = resized.newPoints[resized.newPoints.length - 1];
    assert.ok(Math.abs(p0.x - 100) < 0.01 && Math.abs(p0.y - 150) < 0.01);
    assert.ok(Math.abs(Math.hypot(p1.x - p0.x, p1.y - p0.y) - 189) < 0.01);

    // Linea disegnata da destra verso sinistra -> angolo quota comunque leggibile (0 rad)
    const revLine = makeLine(320, 150, 100, 150);
    const geom = computeDimensionLineGeometry(revLine);
    assert.ok(geom);
    assert.ok(Math.abs(geom.angleRad) < 1e-6);
    assert.ok(Math.abs(geom.lengthPx - 220) < 0.01);
    assert.ok(geom.labelY < 150);
    assert.ok(computeStrokeBBox(revLine) !== null);
  });

  it('normalizes manual cadDimOffset values with clamping and minimum clearance', () => {
    assert.equal(normalizeCadDimOffset(null), null);
    assert.equal(normalizeCadDimOffset(undefined), null);
    assert.equal(normalizeCadDimOffset(''), null);
    assert.equal(normalizeCadDimOffset(NaN), null);
    assert.equal(normalizeCadDimOffset(Infinity), null);
    assert.equal(normalizeCadDimOffset(3), 10);
    assert.equal(normalizeCadDimOffset(-3), -10);
    assert.equal(normalizeCadDimOffset(0), 10);
    assert.equal(normalizeCadDimOffset(999), 320);
    assert.equal(normalizeCadDimOffset(-999), -320);
    assert.equal(normalizeCadDimOffset(-42.34), -42.3);
  });

  it('supports negative signed offsets cleanly in computeDimensionLineGeometry', () => {
    const hLine = makeLine(100, 200, 300, 200);
    const geom = computeDimensionLineGeometry(hLine, { offset: -34, isManual: true });
    assert.ok(geom);
    assert.equal(geom.signedOffset, -34);
    assert.equal(geom.isManual, true);
    // Per linea orizzontale pA=(100,200)->pB=(300,200), normale positiva è verso l'alto (ny=-1),
    // quindi offset negativo (-34) porta la quota e i richiami sotto la linea (y > 200).
    assert.ok(geom.labelY > 200);
    assert.ok(geom.dimStart.y > 200);
    assert.ok(geom.extAStart.y > 200 && geom.extAEnd.y > geom.dimStart.y);
  });

  it('places rectangle dimensions strictly outside each edge', () => {
    const top = makeLine(150, 200, 390, 200);
    const right = makeLine(390, 200, 390, 360);
    const bottom = makeLine(390, 360, 150, 360);
    const left = makeLine(150, 360, 150, 200);

    const layouts = resolvePageDimensionLayouts([top, right, bottom, left], {
      pageWidth: 794,
      pageHeight: 1123
    });
    assert.equal(layouts.length, 4);

    const byStroke = new Map(layouts.map(l => [l.stroke, l]));
    assert.ok(byStroke.get(top).geom.labelY < 200, 'top dim should sit above top edge');
    assert.ok(byStroke.get(bottom).geom.labelY > 360, 'bottom dim should sit below bottom edge');
    assert.ok(byStroke.get(left).geom.labelX < 150, 'left dim should sit left of left edge');
    assert.ok(byStroke.get(right).geom.labelX > 390, 'right dim should sit right of right edge');
  });

  it('separates close parallel lines without overlapping labels and respects manual overrides as obstacles', () => {
    const line1 = makeLine(150, 200, 350, 200);
    const line2 = makeLine(150, 224, 350, 224);

    const autoLayouts = resolvePageDimensionLayouts([line1, line2], {
      pageWidth: 794,
      pageHeight: 1123
    });
    assert.equal(autoLayouts.length, 2);
    const l1 = autoLayouts.find(l => l.stroke === line1).geom;
    const l2 = autoLayouts.find(l => l.stroke === line2).geom;
    assert.ok(Math.abs(l1.labelY - l2.labelY) >= 24, 'parallel labels must stay separated');

    // Manual override: sposta la quota di line1 sotto (y ≈ 260) vicino al centroide di line2
    const manualLine = makeLine(150, 200, 350, 200, { cadDimOffset: -60 });
    const withManual = resolvePageDimensionLayouts([manualLine, line2], {
      pageWidth: 794,
      pageHeight: 1123
    });
    const mGeom = withManual.find(l => l.stroke === manualLine).geom;
    const aGeom = withManual.find(l => l.stroke === line2).geom;
    assert.equal(mGeom.signedOffset, -60);
    assert.equal(mGeom.isManual, true);
    assert.ok(Math.abs(mGeom.labelY - aGeom.labelY) >= 20, 'auto dim must avoid manual dim');
  });

  it('hit-tests dimension labels and segments and computes perpendicular dragged offsets', () => {
    const hLine = makeLine(150, 200, 350, 200);
    const layouts = resolvePageDimensionLayouts([hLine]);
    assert.equal(layouts.length, 1);
    const g = layouts[0].geom;

    const hitLabel = hitTestDimensionLine(layouts, { x: g.labelX + 4, y: g.labelY });
    assert.ok(hitLabel);
    assert.equal(hitLabel.stroke, hLine);

    const hitSeg = hitTestDimensionLine(layouts, { x: g.dimStart.x + 15, y: g.dimStart.y + 4 });
    assert.ok(hitSeg);
    assert.equal(hitSeg.stroke, hLine);

    assert.equal(hitTestDimensionLine(layouts, { x: 600, y: 600 }), null);

    // Drag sopra la linea (y < 200) -> offset positivo
    assert.equal(computeDraggedDimensionOffset(g, { x: 250, y: 150 }), 50);
    // Drag sotto la linea (y > 200) -> offset negativo
    assert.equal(computeDraggedDimensionOffset(g, { x: 250, y: 265 }), -65);
    // Rispetta distanza minima e clamp massimo
    assert.equal(computeDraggedDimensionOffset(g, { x: 250, y: 198 }), 10);
    assert.equal(computeDraggedDimensionOffset(g, { x: 250, y: 202 }), -10);
    assert.equal(computeDraggedDimensionOffset(g, { x: 250, y: 900 }), -320);
  });
});

function sequence(text, zoom = 1, angle = 0) {
  let x = 0;
  return [...text].map(char => {
    const s = char === ',' ? makeDotStroke(x, 130) : char === '.' ? { points: [{ x, y: 132 }] }
      : makeDigitStroke('digit_' + char, { minX: x, minY: 100, w: 22, h: 34 });
    x += /[.,]/.test(char) ? 10 : 28;
    return { points: rotatePointsAround(s.points, 0, 0, angle).map(p => ({ x: p.x / zoom, y: p.y / zoom })) };
  });
}

describe('CAD handwritten dimensions', () => {
  it('reads the same 123,5 including one-point separators across zoom and orientations', () => {
    for (const zoom of [1, 2, 3, 4]) {
      for (const angle of [0, Math.PI / 2, -Math.PI / 4]) {
        for (const text of ['123,5', '123.5']) {
          const ink = sequence(text, zoom, angle);
          const rec = recognizeCadNumberSequence(ink, angle, { recognitionScale: zoom });
          assert.equal(rec?.text, '123,5', [text, zoom, angle].join(' '));
          assert.equal(rec.value, 123.5);
        }
      }
    }
  });

  it('uses the active numeric profile and honors add/replace without matching other symbols', () => {
    const alt = sequence('8')[0].points;
    const old = createEmptyUserSymbolProfile();
    const profile = upsertUserSymbolSample(old, 'digit_3', [alt], 'replace');
    const ink = sequence('128,5', 3, Math.PI / 4);
    const opts = { userProfile: profile, recognitionScale: 3 };
    assert.equal(recognizeCadNumberSequence(ink, Math.PI / 4, opts)?.text, '123,5');
    assert.equal(recognizeCadNumberSequence(sequence('3', 3), 0, opts), null);
    profile.symbols.digit_3.mode = 'add';
    assert.equal(recognizeCadNumberSequence(sequence('3', 3), 0, opts)?.text, '3');
    const greek = upsertUserSymbolSample(old, 'alpha', [alt], 'replace');
    assert.equal(recognizeCadNumberSequence(ink, Math.PI / 4, { ...opts, userProfile: greek })?.text, '128,5');
  });

  it('does not guess between two identical personal digit samples', () => {
    const glyph = sequence('5')[0];
    const a = upsertUserSymbolSample(createEmptyUserSymbolProfile(), 'digit_5', [glyph.points]);
    const userProfile = upsertUserSymbolSample(a, 'digit_6', [glyph.points]);
    assert.equal(recognizeCadNumberSequence([glyph], 0, {userProfile}), null);
  });

  it('recognizes personal multi-stroke digits in writing order, not horizontal order', () => {
    const first = [{x:16,y:0},{x:16,y:20},{x:16,y:36}];
    const second = [{x:13,y:0},{x:0,y:24},{x:20,y:24}];
    const profile = upsertUserSymbolSample(createEmptyUserSymbolProfile(), 'digit_4', [first, second], 'replace');
    const strokes = [first,second].map(points => ({ points }));
    assert.equal(recognizeCadNumberSequence(strokes, 0, {userProfile:profile})?.text, '4');
  });

  it('preserves invalid or incomplete sequences instead of silently consuming a prefix', () => {
    for (const text of ['123,', ',12', '1..2', '1,2.3', '0']) {
      assert.equal(recognizeCadNumberSequence(sequence(text)), null, text);
    }
    assert.equal(recognizeCadNumberSequence([...sequence('12'), {points:[]}]), null);
    assert.equal(recognizeCadNumberSequence([...sequence('12'), {points:[{x:65,y:102}]}]), null);
    assert.equal(recognizeCadNumberSequence([{points:[{x:2,y:15},{x:2,y:48}]}])?.text, '1');
  });

  it('uses rendered labels even outside the segment zone and invalidates after dragging', () => {
    const line = makeLine(80, 330, 400, 330, { cadDimOffset: 150 });
    const ink = [line];
    const layouts = cachedDimensionLayouts(ink);
    const box = {cx:240, cy:180, w:6, h:12, diag:13.4};
    assert.equal(findCandidateLineForAnnotation(ink, box, null, {layouts,physScale:3})?.stroke,line);
    assert.equal(findCandidateLineForAnnotation(ink, box, null, {physScale:3}), null);
    assert.equal(findCandidateLineForAnnotation(ink, {...box,cy:334},null,{physScale:3})?.stroke,line);
    assert.equal(findCandidateLineForAnnotation(ink, {...box,cx:90,cy:330},null,{physScale:3}), null);
    ink.push(sequence('3')[0]);
    assert.equal(cachedDimensionLayouts(ink),layouts);
    line.cadDimOffset = -110;
    assert.equal(cachedDimensionLayouts(ink)[0].geom.labelY,440);
    const lines = [line, makeLine(80, 350, 400, 350)];
    assert.equal(findCandidateLineForAnnotation(lines,{...box,cy:340}),null);
  });

  it('keeps decimal precision and editable labels on short segments', () => {
    const old = makeLine(100, 340, 220, 340, { cadDimOffset: 32 });
    const target = cadUnitsToPx(123.5, 100, 'mm');
    old.points = resizeLineStrokeToLength(old,target).newPoints;
    const [{geom}] = cachedDimensionLayouts([old]);
    assert.equal(formatCadLength(pxToCadUnits(geom.lengthPx,100,'mm'),'mm'), '123,5 mm');
    assert.equal(findCandidateLineForAnnotation([old],{cx:102,cy:340,diag:32})?.stroke,old);
  });

  it('waits longer after a decimal and continues along the chosen baseline', () => {
    assert.equal(cadInputDelay(1,32,32),900);
    assert.equal(cadInputDelay(2,27,32),700);
    assert.equal(cadInputDelay(3,3,32),1500);
    const last = {cx:130,cy:200};
    assert.ok(continuesCadInput(last,{cx:132,cy:207,diag:10},Math.PI/2,4,36));
    assert.ok(!continuesCadInput(last,{cx:155,cy:207,diag:10},Math.PI/2,4,36));
  });
});

describe('Explicit CAD dimensions and length proposals', () => {
  it('only renders placed dimensions and keeps a bare line available for handwriting', () => {
    const a = makeLine(50, 100, 250, 100);
    const b = makeLine(50, 260, 250, 260, { cadDimOffset: -48 });
    const ink = [a, b];
    const layouts = cachedDimensionLayouts(ink);
    assert.deepEqual(layouts.map(slot => slot.stroke), [b]);
    const box = { cx: 150, cy: 100, diag: 34 };
    assert.equal(findCandidateLineForAnnotation(ink, box, null, { layouts })?.stroke, a);
    a.cadDimOffset = 40;
    assert.equal(cachedDimensionLayouts(ink).length, 2);
    delete b.cadDimOffset;
    assert.deepEqual(cachedDimensionLayouts(ink).map(slot => slot.stroke), [a]);
    delete a.cadDimOffset;
    assert.deepEqual(cachedDimensionLayouts(ink), []);
  });

  it('keeps an old manually placed label on save and does not restore a removed label', () => {
    const original = makeLine(80, 330, 400, 330, { cadDimOffset: -95 });
    const opened = unpackStroke(packStroke(original));
    assert.equal(cachedDimensionLayouts([opened])[0].geom.offset, -95);
    delete opened.cadDimOffset;
    assert.deepEqual(cachedDimensionLayouts([unpackStroke(packStroke(opened))]), []);
  });

  it('reads horizontal, oblique and vertical dimensions including bottom-up at tablet zoom', () => {
    for (const zoom of [2, 3, 4]) {
      for (const [line, angle] of [[45, 0], [45, 37], [45, 56], [90, 0], [90, -90], [-65, -65]]) {
        const input = sequence('123,5', zoom, angle * Math.PI / 180);
        const snapshot = structuredClone(input);
        let last, height = 0;
        for (const stroke of input) {
          const box = computeStrokeBBox(stroke);
          if (last) assert.ok(continuesCadWriting(last, box, line * Math.PI / 180, zoom, height));
          height = Math.max(height, box.diag * zoom);
          last = box;
        }
        const result = recognizeCadWriting(input, line * Math.PI / 180, { physScale: zoom });
        assert.equal(result?.text, '123,5', [zoom, line, angle].join(' '));
        assert.deepEqual(input, snapshot);
      }
    }
  });

  it('retains the digit row after a low mark without joining distant ink', () => {
    for (const angle of [0, Math.PI / 4, -Math.PI / 2]) {
      const box = (x, y, diag) => ({
        cx: x * Math.cos(angle) - y * Math.sin(angle),
        cy: x * Math.sin(angle) + y * Math.cos(angle), diag
      });
      const first = box(0, 0, 10), low = box(4, 10, 4), next = box(15, 0, 10);
      assert.ok(continuesCadWriting(first, low, angle, 3, 30));
      assert.ok(continuesCadWriting(low, next, angle, 3, 30, first));
      assert.ok(!continuesCadWriting(low, box(45, 0, 10), angle, 3, 30, first));
    }
  });

  it('handles upright digits distributed along a sloping line', () => {
    const angle = Math.PI / 4;
    const ink = sequence('123,5', 3).map(stroke => {
      const { cx, cy } = computeStrokeBBox(stroke);
      const [c] = rotatePointsAround([{ x: cx, y: cy }], 0, 0, angle);
      return { points: stroke.points.map(p => ({ x: p.x + c.x - cx, y: p.y + c.y - cy })) };
    });
    assert.equal(recognizeCadWriting(ink, angle, { physScale: 3 })?.text, '123,5');
  });

  it('keeps personal digits in all orientations and rejects incomplete amounts', () => {
    const profile = upsertUserSymbolSample(createEmptyUserSymbolProfile(), 'digit_3',
      [sequence('8')[0].points], 'replace');
    const opts = { userProfile: profile, physScale: 3 };
    assert.equal(recognizeCadWriting(sequence('128,5', 3), Math.PI / 4, opts)?.text, '123,5');
    for (const text of ['123,', ',12', '1..2', '1,2.3', '0']) {
      assert.equal(recognizeCadWriting(sequence(text, 3), Math.PI / 4, opts), null, text);
    }
  });
});

describe('Lasso CAD preview', () => {
  function recordingContext() {
    const labels = [], translations = [], angles = [];
    const noop = () => {};
    return {
      labels, translations, angles,
      save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop,
      stroke: noop, fill: noop, rect: noop, measureText: () => ({ width: 40 }),
      translate: (x, y) => translations.push([x, y]),
      rotate: angle => angles.push(angle),
      fillText: label => labels.push(label)
    };
  }
  const opts = { denominator: 1, unit: 'mm' };

  it('updates the live length without rescanning the page or painting a stale duplicate', () => {
    const a = makeLine(180, 300, 420, 300, { cadDimOffset: 60 });
    const b = makeLine(180, 600, 300, 600, { cadDimOffset: 44 });
    const selection = [a], strokes = [a, b];
    beginCadPreview(strokes, selection);
    a.points = makeLine(180, 300, 480, 300).points;
    const points = b.points;
    Object.defineProperty(b, 'points', { get() { throw Error('unselected line read during gesture'); }, configurable: true });
    const canvas = recordingContext();
    drawCadDimensionsForPage(canvas, { strokes }, {
      ...opts, selectedSet: new Set(selection), movingSelection: selection
    });
    assert.deepEqual(canvas.labels, ['31,75 mm']);
    drawSelectedCadDimensions(canvas, strokes, selection, opts);
    assert.deepEqual(canvas.labels, ['31,75 mm', '79,375 mm']);
    assert.deepEqual(canvas.translations.at(-1), [330, 240]);
    endCadPreview(selection);
    Object.defineProperty(b, 'points', { value: points });
    const idle = recordingContext();
    drawSelectedCadDimensions(idle, strokes, selection, opts);
    assert.deepEqual(idle.labels, ['79,375 mm']);
  });

  it('preserves the physical side past vertical, committing only manual offsets at release', () => {
    const a = makeLine(100, 200, 300, 200, { cadDimOffset: -85 });
    const b = makeLine(100, 500, 300, 500);
    const selection = [a, b], strokes = [...selection];
    beginCadPreview(strokes, selection);
    a.points = makeLine(300, 200, 100, 200).points;
    b.points = makeLine(300, 500, 100, 500).points;
    const ctx = recordingContext();
    drawSelectedCadDimensions(ctx, strokes, selection, opts);
    assert.equal(ctx.labels.length, 1);
    assert.ok(ctx.translations.some(([x, y]) => x === 200 && y === 115));
    assert.ok(ctx.angles.every(angle => Math.abs(angle) < 1e-8));
    assert.equal(a.cadDimOffset, -85);
    endCadPreview(selection, (stroke, offset) => { stroke.cadDimOffset = offset; });
    assert.equal(a.cadDimOffset, 85);
    assert.equal(b.cadDimOffset, undefined);
    assert.equal(resolvePageDimensionLayouts(strokes).find(item => item.stroke === a).geom.labelY, 115);
  });

  it('translates a distant manual label once with a snapshot and honours the notebook scale', () => {
    const a = makeLine(100, 400, 340, 400, { cadDimOffset: 220 });
    const selection = [a], strokes = [a];
    beginCadPreview(strokes, selection);
    const ctx = recordingContext();
    drawSelectedCadDimensions(ctx, strokes, selection, { denominator: 10, unit: 'cm' }, { dx: 36, dy: 80 });
    assert.deepEqual(ctx.translations, [[36, 80], [220, 180]]);
    assert.deepEqual(ctx.labels, ['63,5 cm']);
    assert.equal(a.points[0].x, 100);
    endCadPreview(selection);
  });
});
