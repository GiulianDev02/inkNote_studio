import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  serializePagesForPdfExport,
  buildPdfDocumentCore
} from './pdf-export-core.js';

describe('pdf-export-core (Worker & fallback safe)', () => {
  it('serializes runtime pages cleanly without non-enumerable or DOM caches', () => {
    const stroke = {
      tool: 'pen',
      color: '#1e293b',
      size: 4,
      opacity: 1,
      style: 'solid',
      smoothing: 0.45,
      points: [
        { x: 10, y: 20, pressure: 0.5 },
        { x: 50, y: 80, pressure: 0.7 }
      ]
    };
    Object.defineProperty(stroke, '_cacheCanvas', {
      value: { fakeDom: true },
      enumerable: false
    });

    const pages = serializePagesForPdfExport([
      {
        index: 0,
        wrapper: { fakeDomElement: true },
        strokes: [stroke],
        textBoxes: [
          { id: 'tb1', x: 60, y: 90, width: 220, text: 'Appunti PDF', fontFamily: 'sans', fontSize: 16 }
        ]
      }
    ]);

    assert.equal(pages.length, 1);
    assert.equal(pages[0].wrapper, undefined);
    assert.equal(pages[0].strokes.length, 1);
    assert.equal(pages[0].strokes[0]._cacheCanvas, undefined);
    assert.equal(pages[0].textBoxes[0].text, 'Appunti PDF');
  });

  it('builds a valid A4 PDF byte buffer with vector strokes and textBoxes without DOM', async () => {
    const progressEvents = [];
    const pages = serializePagesForPdfExport([
      {
        index: 0,
        strokes: [
          {
            tool: 'pen',
            color: '#000000',
            size: 3,
            opacity: 1,
            style: 'solid',
            smoothing: 0.5,
            points: [
              { x: 40, y: 50, pressure: 0.5 },
              { x: 100, y: 80, pressure: 0.6 },
              { x: 160, y: 120, pressure: 0.55 }
            ]
          },
          {
            tool: 'highlighter',
            color: '#FFEB3B',
            size: 5,
            opacity: 0.35,
            style: 'solid',
            points: [
              { x: 40, y: 200, pressure: 0.5 },
              { x: 240, y: 200, pressure: 0.5 }
            ]
          }
        ],
        textBoxes: [
          {
            id: 'tb1',
            x: 80,
            y: 260,
            width: 300,
            text: 'Esportazione Worker Test',
            fontFamily: 'sans',
            fontSize: 18,
            bold: true,
            italic: false,
            align: 'left',
            color: '#000000',
            angle: 0
          }
        ]
      }
    ]);

    const pdfBytes = await buildPdfDocumentCore({
      pages,
      notebookTitle: 'Quaderno Test',
      paperConfig: { bgPattern: 'ruled', paperColor: null, patternColor: null },
      platformFamily: 'desktop',
      defaultSmoothing: 0.5,
      caps: null,
      options: {
        includeBackground: true,
        includePattern: true,
        includeMargins: true,
        themeDark: false
      }
    }, (done, total) => {
      progressEvents.push({ done, total });
    });

    assert.ok(pdfBytes instanceof Uint8Array);
    assert.ok(pdfBytes.byteLength > 400);
    const header = new TextDecoder().decode(pdfBytes.subarray(0, 5));
    assert.equal(header, '%PDF-');
    assert.deepEqual(progressEvents, [{ done: 1, total: 1 }]);
  });

  it('preserves compact isSymbol textBoxes on serialize and routes Greek/math Unicode to raster fallback', async () => {
    const { computePdfTextBoxPlacements } = await import('./pdf-text-layout.js');
    const symbolBoxes = [
      { id: 'sym1', x: 100, y: 120, width: 32, height: 34, text: 'β', fontFamily: 'serif', fontSize: 22, align: 'center', lineHeight: 1.15, isSymbol: true },
      { id: 'sym2', x: 160, y: 120, width: 36, height: 34, text: '∑', fontFamily: 'serif', fontSize: 22, align: 'center', lineHeight: 1.15, isSymbol: true },
      { id: 'sym3', x: 220, y: 120, width: 44, height: 30, text: '⇒', fontFamily: 'serif', fontSize: 22, align: 'center', lineHeight: 1.15, isSymbol: true }
    ];

    const pages = serializePagesForPdfExport([
      { index: 0, strokes: [], textBoxes: symbolBoxes }
    ]);

    assert.equal(pages[0].textBoxes.length, 3);
    assert.equal(pages[0].textBoxes[0].isSymbol, true);
    assert.equal(pages[0].textBoxes[0].width, 32);
    assert.equal(pages[0].textBoxes[2].text, '⇒');

    // Compact symbol width must NOT be inflated to 80px in PDF placement math
    const placements = computePdfTextBoxPlacements(pages[0].textBoxes[0], {
      lines: ['β'],
      sx: 1,
      sy: 1,
      pdfHeight: 841.89,
      measureLineWidth: () => 12
    });
    assert.equal(placements.length, 1);
    assert.equal(placements[0].x, 100 + 32 * 0.5 - 6);

    // Without DOM canvas in Node, non-WinAnsi symbols must explicitly enter the HD raster fallback path
    await assert.rejects(
      () => buildPdfDocumentCore({
        pages,
        notebookTitle: 'Simboli PDF',
        paperConfig: { bgPattern: 'plain' },
        options: { includeBackground: false, themeDark: false }
      }),
      /Superficie canvas non disponibile per rasterizzazione PDF/
    );
  });
});
