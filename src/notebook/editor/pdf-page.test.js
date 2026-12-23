import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { attachLazyStrokes, isPageStrokesUnpacked } from '../../shared/persistence/lazy-strokes.js';
import { packStrokes, unpackStrokes } from '../../shared/persistence/serialization.js';
import { preparePdfPage, decodePdfPage, serializePdfPage } from './pdf-page.js';
import { buildPdfDocumentCore } from './pdf-export-core.js';

function makeStroke() {
  const points = [
    { x: Math.PI, y: 1.4, pressure: 0.1, tiltX: 3, twist: 55, timeStamp: 127.5 },
    { x: 50, y: 14.7, pressure: 0.6, tiltY: 2, speed: 0.42, pointerType: 'mouse', timeStamp: 129.5 }
  ];
  return {
    tool: 'pen', color: '#222222', size: 2, points,
    curveInterpolation: 'cardinal', curveTension: 0.6, widthScale: 1.1,
    _postSmoothCache: { key: 'preview', points: points.slice(1) }
  };
}

function roundTrip(source) {
  const { page, transfer } = preparePdfPage(source, 1);
  const cloned = structuredClone(page, { transfer });
  assert.ok(transfer.length > 0);
  assert.ok(transfer.every(buffer => !buffer.byteLength));
  return decodePdfPage(cloned);
}

test('PDF transport preserves live coordinates, metadata, smoothing, text and the original buffers', () => {
  const stroke = makeStroke();
  const packed = packStrokes([stroke]);
  const source = { index: 7, wrapper: () => {}, strokes: [stroke], textBoxes: [{ text: 'prova' }] };
  assert.deepEqual(roundTrip(source), serializePdfPage(source, 1));
  assert.ok(packed[0].packed.byteLength);
  assert.equal(stroke.points[0].x, Math.PI);
});

test('exporting a packed page twice leaves history attached and its getter untouched', () => {
  const raw = packStrokes([makeStroke()]);
  const source = attachLazyStrokes({}, raw, () => assert.fail('lazy page accessed'));
  const expected = serializePdfPage({ strokes: unpackStrokes(raw) }, 1);
  assert.deepEqual(roundTrip(source), expected);
  assert.deepEqual(roundTrip(source), expected);
  assert.equal(isPageStrokesUnpacked(source), false);
  assert.ok(raw[0].packed.byteLength);
  assert.ok(raw[0].twist.byteLength);
});

test('PDF requests pages sequentially, reporting only pages already drawn', async () => {
  const events = [];
  const bytes = await buildPdfDocumentCore({ pageCount: 3 },
    (done, total) => events.push([done, total]),
    async index => {
      events.push(index);
      return serializePdfPage({ strokes: [makeStroke()] }, index);
    });
  assert.deepEqual(events, [0, [1, 3], 1, [2, 3], 2, [3, 3]]);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
});
