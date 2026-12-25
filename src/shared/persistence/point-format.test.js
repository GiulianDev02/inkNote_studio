import test from 'node:test';
import assert from 'node:assert/strict';
import { packEditorStroke, packStroke, unpackStroke, optimizeStrokeCopy } from './serialization.js';
import { attachLazyStrokes } from './lazy-strokes.js';
import { compactPointSource, decodePoints } from './stroke-points.js';
import { prepareCloudStrokePayload, compressPageBundle, decompressPageBundle } from './serialization-cloud-core.js';
import { measurePointMemory } from '../../notebook/ink-engine/ink-memory.js';
import { arePackedStrokesEqual, computePackedStrokeBBox } from '../../notebook/history/history-delta.js';
import { encodeTileBatchStrokes, decodeTileBatchStrokes } from '../../notebook/render/tiles/tile-renderer.js';

function sample(tool = 'pencil', variable = false) {
  return { tool, size: 2, grainSeed: 456, color: '#129abc', opacity: 0.8, style: 'solid',
    points: Array.from({ length: 10 }, (_, i) => ({
      x: 45 + i * 0.8, y: 29 - i, pressure: 0.25 + i / 20, speed: 0.123,
      tiltX: variable ? i : 33, tiltY: -10, pointerType: 'pen', twist: variable ? i * 10 : 55
    })) };
}

test('new marker omits tilt from storage while live points stay untouched', () => {
  const s = sample('marker', true);
  s._omitTilt = true;
  s.points.forEach((p, i) => { p.timeStamp = i + 5.2; });
  const a = packEditorStroke(s);
  assert.equal(a.packed.byteLength, 16 * a.count);
  assert.equal(a.fixedTiltX, undefined);
  assert.equal(s.points[3].tiltX, 3);
  assert.equal(unpackStroke(a).points[3].tiltX, 0);
  assert.deepEqual(decodePoints(compactPointSource(s)), s.points.map(p => {
    const out = { ...p };
    if (!p.twist) delete out.twist;
    return out;
  }));
});

test('constant and varying channels survive lazy loading, history and worker transfer', () => {
  for (const variable of [false, true]) {
    const raw = packStroke(sample('pencil', variable));
    const s = packEditorStroke(sample('pencil', variable));
    assert.equal(s.packed.byteLength, (variable ? 24 : 16) * s.count);
    assert.equal(s.fixedTwist, variable ? undefined : 55);
    assert.equal(s.grainSeed, 456);
    assert.equal(s.fixedTiltX, variable ? undefined : 33);
    assert.equal(Boolean(s.twist), variable);
    const deferred = unpackStroke(s, true);
    assert.deepEqual(computePackedStrokeBBox(s), computePackedStrokeBBox(raw));
    assert.ok(arePackedStrokesEqual(s, structuredClone(s)));
    const copy = structuredClone(s);
    if (variable) copy.twist[3]++;
    else copy.fixedTiltX++;
    assert.ok(!arePackedStrokesEqual(s, copy));
    const roundtrip = a => decodeTileBatchStrokes(encodeTileBatchStrokes([a]));
    assert.deepEqual(roundtrip(deferred), roundtrip(unpackStroke(raw, true)));
    assert.ok(deferred._deferredPoints);
    assert.deepEqual(deferred.points, unpackStroke(raw).points);
    assert.equal(compactPointSource(deferred).packed, s.packed);
    assert.equal(packEditorStroke(deferred).packed, s.packed);
  }
});

test('legacy marker tilt remains intact and conversion is optional and idempotent', () => {
  const old = packStroke(sample('marker', true));
  const snapshot = structuredClone(old);
  const loaded = unpackStroke(old, true);
  assert.equal(packEditorStroke(loaded).pointFormat, undefined);
  const copy = optimizeStrokeCopy(old);
  assert.deepEqual(old, snapshot);
  assert.deepEqual(unpackStroke(copy), unpackStroke(old));
  assert.equal(copy.stride, 6);
  assert.equal(optimizeStrokeCopy(copy), copy);
});

test('mixed pointer types keep all legacy channels', () => {
  const input = sample();
  input.points[2].pointerType = 'mouse';
  const s = packEditorStroke(input);
  assert.equal(s.pointFormat, undefined);
  assert.equal(optimizeStrokeCopy(s), s);
  assert.equal(unpackStroke(s).points[2].pointerType, 'mouse');
});

test('unknown layouts and broken channels cannot be read as legacy data or backed up', () => {
  const s = packEditorStroke(sample());
  for (const invalid of [{ pointFormat: 3 }, { stride: 6 }, { count: 15 }, { pointer: 5 },
    { fixedTiltX: 120 }, { twist: new Float32Array(2) }]) {
    const bad = { ...s, ...invalid };
    for (const read of [unpackStroke, optimizeStrokeCopy, prepareCloudStrokePayload]) {
      assert.throws(() => read(bad));
    }
  }
});

test('cloud and backup quantization agrees with legacy for mixed formats', async () => {
  for (const variable of [true, false]) {
    const a = packStroke(sample('pencil', variable));
    const b = optimizeStrokeCopy(a);
    const bundle = await compressPageBundle([a,b].map(prepareCloudStrokePayload));
    const { strokes } = await decompressPageBundle(bundle);
    assert.equal(strokes[0].pointFormat, undefined);
    assert.equal(strokes[1].pointFormat, 2);
    assert.deepEqual(unpackStroke(strokes[1]), unpackStroke(strokes[0]));
  }
});

test('memory sample never wakes lazy pages or counts shared point buffers twice', () => {
  const s = packEditorStroke(sample());
  const lazy = attachLazyStrokes({}, [s], () => assert.fail('unexpected page load'));
  const d = unpackStroke(s, true);
  const m = measurePointMemory(lazy);
  assert.equal(m.pointBufferBytes, 160);
  assert.equal(m.compactPoints, 10);
  assert.deepEqual(measurePointMemory({ strokes: [d] }), m);
  assert.ok(d._deferredPoints);
  void d.points;
  const n = measurePointMemory({ strokes: [d] });
  assert.equal(n.pointBufferBytes, 160);
  assert.equal(n.expandedPoints, 10);
  assert.equal(n.compactStrokes, 0);
});
