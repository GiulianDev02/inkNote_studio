import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPaperPatternPrimitives,
  getDefaultPaperColors,
  getPaperMarginBounds,
  resolvePaperColors
} from './paper-pattern-spec.js';

test('getPaperMarginBounds returns left/right A4 print margin positions', () => {
  const bounds = getPaperMarginBounds(794, 1123);
  assert.deepEqual(bounds, {
    left: 47,
    right: 747,
    top: 0,
    bottom: 1123,
    width: 700,
    height: 1123
  });
});

test('ruled pattern spans full page width with step 32 and renders two vertical margin lines', () => {
  const spec = buildPaperPatternPrimitives('ruled', 794, 1123, { showMargins: true });
  assert.equal(spec.kind, 'ruled');
  assert.equal(spec.dots.length, 0);
  assert.ok(spec.lines.length > 0);
  assert.deepEqual(spec.lines[0], { x1: 0, y1: 60, x2: 794, y2: 60 });
  assert.deepEqual(spec.lines[1], { x1: 0, y1: 92, x2: 794, y2: 92 });
  assert.ok(spec.lines[spec.lines.length - 1].y1 < 1123);
  assert.deepEqual(spec.marginLines, [
    { x1: 47, y1: 0, x2: 47, y2: 1123 },
    { x1: 747, y1: 0, x2: 747, y2: 1123 }
  ]);
});

test('grid pattern produces full-span 25px grid lines from origin with optional side margin lines', () => {
  const spec = buildPaperPatternPrimitives('grid', 794, 1123, { showMargins: true });
  assert.equal(spec.kind, 'grid');
  assert.equal(spec.dots.length, 0);
  assert.deepEqual(spec.lines[0], { x1: 0, y1: 0, x2: 0, y2: 1123 });
  assert.deepEqual(spec.lines[1], { x1: 25, y1: 0, x2: 25, y2: 1123 });
  const horizontals = spec.lines.filter(l => l.y1 === l.y2);
  assert.deepEqual(horizontals[0], { x1: 0, y1: 0, x2: 794, y2: 0 });
  assert.deepEqual(horizontals[1], { x1: 0, y1: 25, x2: 794, y2: 25 });
  assert.equal(spec.marginLines.length, 2);

  const withoutMargins = buildPaperPatternPrimitives('grid', 794, 1123, { showMargins: false });
  assert.equal(withoutMargins.marginLines.length, 0);
  assert.equal(withoutMargins.lines.length, spec.lines.length);
});

test('dots pattern uses full-page 20px X step, 24px Y step and radius 1.2', () => {
  const spec = buildPaperPatternPrimitives('dots', 794, 1123, { showMargins: true });
  assert.equal(spec.kind, 'dots');
  assert.equal(spec.lines.length, 0);
  assert.deepEqual(spec.dots[0], { x: 20, y: 20, r: 1.2 });
  assert.deepEqual(spec.dots[1], { x: 20, y: 44, r: 1.2 });
  assert.equal(spec.marginLines.length, 2);
});

test('blank pattern and includePattern:false still honor showMargins independently', () => {
  const blankWithMargins = buildPaperPatternPrimitives('blank', 794, 1123, { showMargins: true });
  assert.equal(blankWithMargins.kind, 'blank');
  assert.equal(blankWithMargins.lines.length, 0);
  assert.equal(blankWithMargins.dots.length, 0);
  assert.equal(blankWithMargins.marginLines.length, 2);

  const blankNoMargins = buildPaperPatternPrimitives('blank', 794, 1123, { showMargins: false });
  assert.equal(blankNoMargins.marginLines.length, 0);

  const onlyMarginsPdf = buildPaperPatternPrimitives('grid', 794, 1123, {
    includePattern: false,
    showMargins: true
  });
  assert.equal(onlyMarginsPdf.lines.length, 0);
  assert.equal(onlyMarginsPdf.marginLines.length, 2);
});

test('default dark paper palette uses Grafite neutra dark paper with balanced lines and muted red margins', () => {
  const dark = getDefaultPaperColors(true);
  assert.equal(dark.paper, '#23262C');
  assert.equal(dark.line, '#374152');
  assert.equal(dark.dot, '#536075');
  assert.equal(dark.margin, '#7A424C');

  const light = getDefaultPaperColors(false);
  assert.equal(light.margin, '#f5c2c7');

  const resolvedCustom = resolvePaperColors({ isDark: true, paperColor: '#111111', patternColor: '#abcdef' });
  assert.equal(resolvedCustom.bgFill, '#111111');
  assert.equal(resolvedCustom.lineColor, '#abcdef');
  assert.equal(resolvedCustom.dotColor, '#abcdef');
  assert.equal(resolvedCustom.marginColor, '#7A424C');
});

test('cornell, isometric and staff templates generate expected geometry within page bounds', () => {
  const cornell = buildPaperPatternPrimitives('cornell', 794, 1123, { showMargins: true });
  assert.equal(cornell.kind, 'cornell');
  assert.ok(cornell.lines.length > 5);
  assert.equal(cornell.accentLines.length, 3);
  cornell.accentLines.forEach((l) => {
    assert.ok(l.x1 >= 0 && l.x2 <= 794 && l.y1 >= 0 && l.y2 <= 1123);
  });

  const iso = buildPaperPatternPrimitives('isometric', 794, 1123, { showMargins: false });
  assert.equal(iso.kind, 'isometric');
  assert.ok(iso.lines.length > 10);
  iso.lines.forEach((l) => {
    assert.ok(l.x1 >= -0.01 && l.x1 <= 794.01 && l.x2 >= -0.01 && l.x2 <= 794.01);
    assert.ok(l.y1 >= -0.01 && l.y1 <= 1123.01 && l.y2 >= -0.01 && l.y2 <= 1123.01);
  });

  const staff = buildPaperPatternPrimitives('staff', 794, 1123, { showMargins: false });
  assert.equal(staff.kind, 'staff');
  assert.ok(staff.lines.length >= 10);
  assert.equal(staff.lines.length % 5, 0);
  assert.ok(staff.accentLines.length >= 4);
});

test('pattern spacing tight and wide scale ruled/grid/dots line density consistently', () => {
  const tight = buildPaperPatternPrimitives('ruled', 794, 1123, { spacing: 'tight' });
  const normal = buildPaperPatternPrimitives('ruled', 794, 1123, { spacing: 'normal' });
  const wide = buildPaperPatternPrimitives('ruled', 794, 1123, { spacing: 'wide' });

  assert.ok(tight.lines.length > normal.lines.length);
  assert.ok(normal.lines.length > wide.lines.length);

  const gridTight = buildPaperPatternPrimitives('grid', 794, 1123, { spacing: 'tight' });
  const gridWide = buildPaperPatternPrimitives('grid', 794, 1123, { spacing: 'wide' });
  assert.ok(gridTight.lines.length > gridWide.lines.length);

  const dotsTight = buildPaperPatternPrimitives('dots', 794, 1123, { spacing: 'tight' });
  const dotsWide = buildPaperPatternPrimitives('dots', 794, 1123, { spacing: 'wide' });
  assert.ok(dotsTight.dots.length > dotsWide.dots.length);
});
