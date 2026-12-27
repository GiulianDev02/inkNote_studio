import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_CSS_PX_PER_MM } from '../../../shared/core/platform.js';
import {
  DEFAULT_CAD_SCALE_DENOMINATOR,
  DEFAULT_CAD_UNIT,
  calibrateDenominatorFromSegmentPx,
  cadUnitsToPx,
  computePageAreaCad,
  extractLineLengthFromStroke,
  findNearestStandardScale,
  findNearestStrokeSegment,
  formatCadLength,
  formatCadScaleRatio,
  isStandardCadScale,
  normalizeCadScaleDenominator,
  normalizeCadUnit,
  parseCadNumberInput,
  pxPerCadUnit,
  pxToCadUnits
} from './cad-scale.js';

test('defaults and normalization handle invalid values safely', () => {
  assert.equal(DEFAULT_CAD_UNIT, 'm');
  assert.equal(DEFAULT_CAD_SCALE_DENOMINATOR, 100);
  assert.equal(normalizeCadUnit('cm'), 'cm');
  assert.equal(normalizeCadUnit('km'), 'm');
  assert.equal(normalizeCadUnit(null), 'm');
  assert.equal(normalizeCadScaleDenominator('50'), 50);
  assert.equal(normalizeCadScaleDenominator('12,5'), 12.5);
  assert.equal(normalizeCadScaleDenominator(-10), 100);
  assert.equal(normalizeCadScaleDenominator('abc'), 100);
  assert.equal(normalizeCadScaleDenominator(0.0001), 0.01);
  assert.equal(normalizeCadScaleDenominator(999999), 100000);
});

test('parseCadNumberInput supports Italian decimal comma and dot formats', () => {
  assert.equal(parseCadNumberInput('4,50'), 4.5);
  assert.equal(parseCadNumberInput('4.50'), 4.5);
  assert.equal(parseCadNumberInput(' 12,75 '), 12.75);
  assert.equal(parseCadNumberInput('1.250,5'), 1250.5);
  assert.equal(parseCadNumberInput('1,250.5'), 1250.5);
  assert.equal(Number.isNaN(parseCadNumberInput('')), true);
  assert.equal(Number.isNaN(parseCadNumberInput('abc')), true);
});

test('unit conversions are exact round-trips across scales and units', () => {
  const pxFor45Mm = 45 * BASE_CSS_PX_PER_MM;

  // At 1:100, 45 mm on paper equals 4.50 m = 450 cm = 4500 mm
  assert.ok(Math.abs(pxToCadUnits(pxFor45Mm, 100, 'm') - 4.5) < 1e-6);
  assert.ok(Math.abs(pxToCadUnits(pxFor45Mm, 100, 'cm') - 450) < 1e-6);
  assert.ok(Math.abs(pxToCadUnits(pxFor45Mm, 100, 'mm') - 4500) < 1e-6);

  // Inverse conversion
  assert.ok(Math.abs(cadUnitsToPx(4.5, 100, 'm') - pxFor45Mm) < 1e-6);
  assert.ok(Math.abs(cadUnitsToPx(250, 50, 'cm') - 50 * BASE_CSS_PX_PER_MM) < 1e-6);
  assert.ok(Math.abs(cadUnitsToPx(10, 1, 'mm') - 10 * BASE_CSS_PX_PER_MM) < 1e-6);
  assert.ok(Math.abs(pxPerCadUnit(100, 'm') - 10 * BASE_CSS_PX_PER_MM) < 1e-6);
});

test('A4 sheet area readout matches 1:100 meters and updates with orientation/scale', () => {
  const portrait = computePageAreaCad(794, 1123, 100, 'm');
  assert.equal(portrait.label, '21,0 × 29,7 m');

  const landscape = computePageAreaCad(1123, 794, 100, 'm');
  assert.equal(landscape.label, '29,7 × 21,0 m');

  const scale1to1Mm = computePageAreaCad(794, 1123, 1, 'mm');
  assert.equal(scale1to1Mm.label, '210 × 297 mm');
});

test('formatCadScaleRatio and formatCadLength use Italian decimal formatting', () => {
  assert.equal(formatCadScaleRatio(100), '1:100');
  assert.equal(formatCadScaleRatio(100.05), '1:100,05');
  assert.equal(formatCadScaleRatio(98.4), '1:98,4');
  assert.equal(formatCadLength(4.5, 'm'), '4,50 m');
  assert.equal(formatCadLength(0.045, 'm'), '0,045 m');
  assert.equal(formatCadLength(125.4, 'cm'), '125,4 cm');
  assert.equal(formatCadLength(320, 'mm'), '320 mm');
});

test('calibrateDenominatorFromSegmentPx computes exact ratio and nearest standard scale', () => {
  const pxFor45Mm = 45 * BASE_CSS_PX_PER_MM;
  assert.equal(calibrateDenominatorFromSegmentPx(pxFor45Mm, 4.5, 'm'), 100);
  assert.equal(calibrateDenominatorFromSegmentPx(pxFor45Mm, 225, 'cm'), 50);
  assert.equal(calibrateDenominatorFromSegmentPx(pxFor45Mm, 45, 'mm'), 1);
  assert.equal(calibrateDenominatorFromSegmentPx(0, 4.5, 'm'), null);
  assert.equal(calibrateDenominatorFromSegmentPx(100, 0, 'm'), null);

  assert.equal(isStandardCadScale(100), true);
  assert.equal(isStandardCadScale(98.4), false);

  const near100 = findNearestStandardScale(98.4);
  assert.equal(near100.scale, 100);
  assert.ok(near100.relativeError < 0.02);

  const near50 = findNearestStandardScale(52);
  assert.equal(near50.scale, 50);
});

test('extractLineLengthFromStroke and findNearestStrokeSegment select closest straight line', () => {
  const line = {
    isShape: true,
    shapeType: 'line',
    points: [{ x: 100, y: 100 }, { x: 200, y: 100 }]
  };
  const info = extractLineLengthFromStroke(line);
  assert.ok(info);
  assert.equal(info.lengthPx, 100);
  assert.equal(info.isStraight, true);

  const curved = {
    points: [{ x: 100, y: 104 }, { x: 150, y: 160 }, { x: 200, y: 104 }]
  };
  const nearest = findNearestStrokeSegment([curved, line], { x: 150, y: 102 }, 18);
  assert.ok(nearest);
  assert.equal(nearest.stroke, line);
  assert.equal(findNearestStrokeSegment([line], { x: 500, y: 500 }, 18), null);
});
