import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSvgCirclePath,
  buildSvgPolygonPath,
  canExportStrokeAsVector,
  partitionStrokesForPdfExport,
  computeStrokePdfVector
} from './stroke-pdf-vector.js';

test('canExportStrokeAsVector distinguishes vector tools from pencil', () => {
  assert.equal(canExportStrokeAsVector({ tool: 'pen', points: [{ x: 10, y: 10 }] }), true);
  assert.equal(canExportStrokeAsVector({ tool: 'marker', points: [{ x: 10, y: 10 }] }), true);
  assert.equal(canExportStrokeAsVector({ tool: 'highlighter', points: [{ x: 10, y: 10 }] }), true);
  assert.equal(canExportStrokeAsVector({ tool: 'pencil', points: [{ x: 10, y: 10 }] }), false);
  assert.equal(canExportStrokeAsVector({ tool: 'pen', points: [] }), false);
});

test('partitionStrokesForPdfExport preserves exact z-order batches', () => {
  const pen1 = { tool: 'pen', points: [{ x: 1, y: 1 }] };
  const marker1 = { tool: 'marker', points: [{ x: 2, y: 2 }] };
  const pencil1 = { tool: 'pencil', points: [{ x: 3, y: 3 }] };
  const hl1 = { tool: 'highlighter', points: [{ x: 4, y: 4 }] };

  const batches = partitionStrokesForPdfExport([pen1, marker1, pencil1, hl1]);
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.map(b => [b.type, b.strokes.length]), [
    ['vector', 2],
    ['raster', 1],
    ['vector', 1]
  ]);
});

test('computeStrokePdfVector generates filled ribbon SVG path for pen and preserves color inversion', () => {
  const stroke = {
    tool: 'pen',
    color: '#000000',
    size: 4,
    opacity: 0.85,
    smoothing: 0.4,
    points: [
      { x: 50, y: 100, pressure: 0.5 },
      { x: 100, y: 110, pressure: 0.6 },
      { x: 160, y: 120, pressure: 0.5 }
    ]
  };
  const light = computeStrokePdfVector(stroke, { effectiveInkDark: false, sx: 0.75, sy: 0.75 });
  assert.equal(light.kind, 'fill');
  assert.ok(light.svgPath.startsWith('M '));
  assert.ok(light.svgPath.endsWith(' Z'));
  assert.equal(light.colorHex, '#000000');
  assert.equal(light.opacity, 0.85);
  assert.equal(light.blendMode, null);

  const dark = computeStrokePdfVector(stroke, { effectiveInkDark: true, sx: 0.75, sy: 0.75 });
  assert.equal(dark.colorHex, '#FFFFFF');
});

test('computeStrokePdfVector handles dashed lines and highlighter blend modes', () => {
  const dashed = {
    tool: 'marker',
    style: 'dashed',
    color: '#2563eb',
    size: 3,
    points: [{ x: 10, y: 20, pressure: 0.5 }, { x: 210, y: 20, pressure: 0.5 }]
  };
  const dashDesc = computeStrokePdfVector(dashed, { sx: 0.75, sy: 0.75 });
  assert.equal(dashDesc.kind, 'stroke');
  assert.ok(Array.isArray(dashDesc.dashArray) && dashDesc.dashArray.length === 2);

  const hl = {
    tool: 'highlighter',
    color: '#facc15',
    size: 5,
    opacity: 0.4,
    points: [{ x: 10, y: 40 }, { x: 120, y: 40 }]
  };
  const hlLight = computeStrokePdfVector(hl, { effectiveInkDark: false, sx: 0.75, sy: 0.75 });
  assert.equal(hlLight.kind, 'stroke');
  assert.equal(hlLight.blendMode, 'multiply');
  assert.equal(hlLight.opacity, 0.4);

  const hlDark = computeStrokePdfVector(hl, { effectiveInkDark: true, sx: 0.75, sy: 0.75 });
  assert.equal(hlDark.blendMode, 'screen');
});

test('buildSvgPolygonPath includes scaled sharpCaps and buildSvgCirclePath forms closed loop', () => {
  const poly = buildSvgPolygonPath(
    [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }],
    0.5,
    0.5,
    [{ x: 10, y: 5, r: 4 }]
  );
  assert.ok(poly.includes('M 0 0 L 10 0 L 10 5 L 0 5 Z'));
  assert.ok(poly.includes(' A 2 2 '));

  const circle = buildSvgCirclePath(10, 20, 5, 1);
  assert.ok(circle.startsWith('M 15 20 A 5 5'));
  assert.ok(circle.endsWith(' Z'));
});

test('computeStrokePdfVector applies legacySmoothingStrength to unbaked legacy strokes and preserves postBaked strokes', () => {
  const zigzagPts = Array.from({ length: 14 }, (_, i) => ({
    x: 40 + i * 12,
    y: 100 + (i > 0 && i < 13 ? (i % 2 === 0 ? 2.5 : -2.5) : 0),
    pressure: 0.5,
    pointerType: 'pen',
    timeStamp: 1000 + i * 16.67
  }));

  const legacyStroke = {
    tool: 'pen',
    color: '#000000',
    size: 4,
    smoothing: 0,
    points: zigzagPts.map((p) => ({ ...p }))
  };
  const bakedStroke = {
    ...legacyStroke,
    postBaked: true,
    points: zigzagPts.map((p) => ({ ...p }))
  };

  const vecLegacyOff = computeStrokePdfVector(legacyStroke, {
    inkPipeline: { enablePostSmoothing: false },
    legacySmoothingStrength: 35
  });
  const vecLegacyOn = computeStrokePdfVector(legacyStroke, {
    inkPipeline: { enablePostSmoothing: true },
    legacySmoothingStrength: 35
  });
  const vecBakedOn = computeStrokePdfVector(bakedStroke, {
    inkPipeline: { enablePostSmoothing: true },
    legacySmoothingStrength: 35
  });

  assert.notEqual(vecLegacyOn.svgPath, vecLegacyOff.svgPath, 'legacy stroke PDF vector should be smoothed when enablePostSmoothing is enabled');
  assert.equal(vecBakedOn.svgPath, vecLegacyOff.svgPath, 'postBaked stroke PDF vector must remain untouched by legacySmoothingStrength');
});

test('computeStrokePdfVector ignores defaultSmoothing on unbaked legacy strokes without saved smoothing and obeys legacySmoothingStrength', () => {
  const zigzagPts = Array.from({ length: 14 }, (_, i) => ({
    x: 40 + i * 12,
    y: 100 + (i > 0 && i < 13 ? (i % 2 === 0 ? 2.5 : -2.5) : 0),
    pressure: 0.5,
    pointerType: 'pen',
    timeStamp: 1000 + i * 16.67
  }));

  const noSmoothingLegacy = {
    tool: 'pen',
    color: '#000000',
    size: 4,
    points: zigzagPts.map((p) => ({ ...p }))
  };

  const vecOff = computeStrokePdfVector(noSmoothingLegacy, {
    inkPipeline: { enablePostSmoothing: false },
    defaultSmoothing: 0.85,
    legacySmoothingStrength: 35
  });
  const vecZero = computeStrokePdfVector(noSmoothingLegacy, {
    inkPipeline: { enablePostSmoothing: true },
    defaultSmoothing: 0.85,
    legacySmoothingStrength: 0
  });
  const vec35 = computeStrokePdfVector(noSmoothingLegacy, {
    inkPipeline: { enablePostSmoothing: true },
    defaultSmoothing: 0.85,
    legacySmoothingStrength: 35
  });

  assert.equal(vecZero.svgPath, vecOff.svgPath, 'legacySmoothingStrength=0 must not fall back to defaultSmoothing=0.85');
  assert.notEqual(vec35.svgPath, vecZero.svgPath, 'legacySmoothingStrength=35 must smooth legacy stroke without saved smoothing');
});

