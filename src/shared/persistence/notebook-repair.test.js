import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PACKED_STRIDE,
  repairStrokeRecord,
  repairPageRecord,
  repairLoadedNotebook
} from './notebook-repair.js';
import { packStroke, unpackStroke, unpackStrokes } from './serialization.js';
import { normalizeTextBox } from '../../notebook/tools/text-helpers.js';
import { getRawStrokeBBox } from '../../notebook/render/stroke-geometry.js';

describe('notebook-repair: safe automatic repair on load', () => {
  it('leaves healthy packed strokes completely untouched with zero buffer reallocation', () => {
    const packed = packStroke({
      tool: 'pen',
      color: '#111827',
      size: 3.5,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 100, y: 120, pressure: 0.4, tiltX: 5, tiltY: -3, speed: 12, pointerType: 'pen' },
        { x: 150, y: 160, pressure: 0.7, tiltX: 4, tiltY: -2, speed: 18, pointerType: 'pen' }
      ]
    });

    const res = repairStrokeRecord(packed);
    assert.equal(res.changed, false);
    assert.equal(res.dropped, false);
    assert.equal(res.stroke, packed);
  });

  it('repairs oversized count, NaN coordinates, and out-of-range scalars inside packed strokes', () => {
    const buf = new Float32Array(3 * PACKED_STRIDE);
    // point 0: valid
    buf[0] = 50; buf[1] = 80; buf[2] = 0.6; buf[3] = 2; buf[4] = -1; buf[5] = 10; buf[6] = 0;
    // point 1: NaN coordinate (should be stripped)
    buf[7] = NaN; buf[8] = 120; buf[9] = 0.5; buf[10] = 0; buf[11] = 0; buf[12] = 0; buf[13] = 0;
    // point 2: valid x/y, corrupted pressure/tilt/speed/pointerType
    buf[14] = 90; buf[15] = 140; buf[16] = NaN; buf[17] = 500; buf[18] = -500; buf[19] = -12; buf[20] = 99;

    const corrupted = {
      tool: 'pen',
      color: '#000000',
      size: NaN,
      opacity: Infinity,
      style: 'solid',
      packed: buf,
      count: 999_999_999
    };

    const res = repairStrokeRecord(corrupted);
    assert.equal(res.dropped, false);
    assert.equal(res.changed, true);
    assert.equal(res.stroke.count, 2);
    assert.equal(res.stroke.size, 3);
    assert.equal(res.stroke.opacity, 1);
    assert.equal(res.stroke.packed.length, 2 * PACKED_STRIDE);
    assert.equal(res.stroke.packed[0], 50);
    assert.equal(res.stroke.packed[7], 90);
    assert.equal(res.stroke.packed[9], 0.5);
    assert.equal(res.stroke.packed[10], 90);
    assert.equal(res.stroke.packed[11], -90);
    assert.equal(res.stroke.packed[12], 0);
    assert.equal(res.stroke.packed[13], 0);

    const unpacked = unpackStroke(corrupted);
    assert.ok(unpacked);
    assert.equal(unpacked.points.length, 2);
    assert.ok(unpacked.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  });

  it('coerces array-like serialized packed buffers and drops irreparably corrupt strokes', () => {
    const objPacked = {
      tool: 'marker',
      color: '#ef4444',
      size: 4,
      opacity: 1,
      packed: { 0: 10, 1: 20, 2: 0.5, 3: 0, 4: 0, 5: 1, 6: 0 },
      count: 1
    };
    const repairedObj = repairStrokeRecord(objPacked);
    assert.equal(repairedObj.dropped, false);
    assert.equal(repairedObj.changed, true);
    assert.ok(repairedObj.stroke.packed instanceof Float32Array);

    const garbage = [
      null,
      'invalid',
      { tool: 'pen', packed: {}, count: 50 },
      { tool: 'pen', points: [{ x: NaN, y: Infinity }, { x: 1e9, y: 20 }] },
      repairedObj.stroke
    ];

    const unpacked = unpackStrokes(garbage);
    assert.equal(unpacked.length, 1);
    assert.equal(unpacked[0].points[0].x, 10);
    assert.equal(unpacked[0].points[0].y, 20);
  });

  it('repairs NaN text boxes and guards getRawStrokeBBox against non-finite coordinates', () => {
    const tb = normalizeTextBox({
      id: 'tb_1',
      x: NaN,
      y: Infinity,
      width: NaN,
      height: -10,
      fontSize: NaN,
      text: 'Appunti'
    });
    assert.equal(tb.x, 40);
    assert.equal(tb.y, 60);
    assert.equal(tb.width, 260);
    assert.equal(tb.fontSize, 18);
    assert.ok(Number.isFinite(tb.height) && tb.height >= 24);

    assert.equal(getRawStrokeBBox({ points: [{ x: NaN, y: Infinity }] }), null);
    assert.deepEqual(
      getRawStrokeBBox({ points: [{ x: NaN, y: 10 }, { x: 20, y: 30 }, { x: 50, y: 60 }] }),
      { minX: 20, maxX: 50, minY: 30, maxY: 60, len: 3 }
    );
  });

  it('repairs a full notebook with corrupted pages, NaN lastPageIndex, and invalid textBoxes', () => {
    const validStroke = packStroke({
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 30, y: 40, pressure: 0.5 }
      ]
    });

    const nb = {
      id: 'nb_corrupt',
      title: 'Quaderno Test',
      lastPageIndex: NaN,
      pageCount: 99,
      pages: [
        {
          pageIndex: 0,
          pageId: 'pg_1',
          strokes: [
            null,
            { tool: 'pen', packed: new Float32Array([NaN, NaN, 0.5, 0, 0, 0, 0]), count: 1 },
            validStroke
          ],
          textBoxes: [null, { id: 'tb_bad', x: NaN, y: 50, fontSize: NaN, text: 'Ok' }]
        },
        null
      ]
    };

    const summary = repairLoadedNotebook(nb);
    assert.equal(summary.repaired, true);
    assert.equal(summary.dataRepaired, true);
    assert.equal(summary.metadataRepaired, true);
    assert.equal(summary.orderRepaired, true);
    assert.equal(summary.removedCorruptStrokes, 2);
    assert.deepEqual(summary.repairedPageIds, ['pg_1']);
    assert.equal(nb.pages.length, 1);
    assert.equal(nb.pages[0].strokes.length, 1);
    assert.equal(nb.pages[0].textBoxes.length, 1);
    assert.equal(nb.pages[0].textBoxes[0].x, 40);
    assert.equal(nb.lastPageIndex, 0);
    assert.equal(nb.pageCount, 1);

    // Second pass must report clean (zero further repairs)
    const second = repairLoadedNotebook(nb);
    assert.equal(second.repaired, false);
  });

  it('repairs corrupt page arrays inside repairPageRecord', () => {
    const page = { pageId: 'pg_x', strokes: 'corrupt', textBoxes: 'corrupt' };
    const res = repairPageRecord(page);
    assert.equal(res.pageChanged, true);
    assert.deepEqual(page.strokes, []);
    assert.deepEqual(page.textBoxes, []);
  });
});
