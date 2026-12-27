import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cadScaleBar, pageCadScale, pxToCadUnits } from './cad-scale.js';
import { fitsSheet, segmentAtLength, planCadScale } from './cad-drawing-scale.js';
import { packStroke, unpackStroke } from '../../../shared/persistence/serialization.js';
import { normalizeCadPageScales } from '../../../shared/persistence/cad-page-scales.js';
import { prepareCloudStrokePayload, compressPageBundle, decompressPageBundle } from '../../../shared/persistence/serialization-cloud-core.js';

const line = (x, y, dx, dy) => ({ isShape: true, tool: 'pen', size: 2, color: '#000000',
  points: [{ x, y }, { x: x + dx, y: y + dy }] });
const sheet = { width: 794, height: 1123, from: 1 };

test('Scale follow page identity, never page order', () => {
  const pages = [{ pageId: 'a' }, { pageId: 'b' }];
  const state = { pages, activePageIndex: 0, cadScaleDenominator: 50,
    cadPageScales: normalizeCadPageScales({ a: 12.5, b: -2, c: Infinity }) };
  assert.equal(pageCadScale(state), 12.5);
  pages.reverse();
  assert.equal(pageCadScale(state), 50);
  assert.equal(pageCadScale(state, pages[1]), 12.5);
});

test('Scale bar tracks zoom without changing physical distances', () => {
  for (const zoom of [0.25, 1, 2, 4]) {
    const { width, labels } = cadScaleBar(100, zoom);
    const [n, unit] = labels[2].split(' ');
    assert.ok(Math.abs(pxToCadUnits(width / zoom, 100, unit) - Number(n.replace(',', '.'))) < 1e-6);
  }
});

test('Fit includes other geometry and only transforms CAD objects, without mutating the source', () => {
  const target = line(780, 25, -40, 30);
  const other = { ...line(780, 25, 0, 100), cadDimOffset: 50 };
  const free = { ...other, cadDimOffset: null, isShape: false };
  const strokes = [target, other, free, { ...target, cadGeometry: false },
    { ...other, tool: 'highlighter' }, line(20, 20, 10, 0)];
  const segment = segmentAtLength(target, 1100);
  assert.ok(!fitsSheet(segment, sheet.width, sheet.height, 1));
  const preview = planCadScale({ ...sheet, strokes, target, segment, digits: [strokes.at(-1)] });
  assert.equal(preview.to, 10);
  assert.equal(preview.items.length, 2);
  const [first, second] = preview.items.map(item => item.points);
  assert.equal(first[0].x, second[0].x);
  assert.equal(first[0].y, second[0].y);
  assert.equal(second[1].y - second[0].y, 10);
  assert.equal(first.at(-1).x - first[0].x, -88);
  assert.equal(first.at(-1).y - first[0].y, 66);
  assert.equal(target.points[1].x, 740);
  assert.equal(other.points[1].y, 125);
  assert.ok(fitsSheet(first, sheet.width, sheet.height, 8));
});

test('No clipping, truncation or huge allocation on invalid scales and extremely long input', () => {
  const target = line(55, 60, 400, 0);
  const base = { ...sheet, strokes: [target] };
  assert.equal(planCadScale({ ...base, to: 0.1 }), null);
  assert.equal(planCadScale({ ...base, target, segment: segmentAtLength(target, 1e100) }), null);
});

test('CAD and annotation classification survives local and compressed cloud round trips', async () => {
  const strokes = [true, false].map(cadGeometry => packStroke({ ...line(10, 20, 120, 0), cadGeometry }));
  assert.deepEqual(strokes.map(s => unpackStroke(s).cadGeometry), [true, false]);
  const bundle = await compressPageBundle(strokes.map(prepareCloudStrokePayload));
  const result = await decompressPageBundle(bundle);
  assert.deepEqual(result.strokes.map(s => s.cadGeometry), [true, false]);
});
