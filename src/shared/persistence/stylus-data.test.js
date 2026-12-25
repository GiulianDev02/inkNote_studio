import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { packStroke, unpackStroke } from './serialization.js';
import { prepareCloudStrokePayload, compressPageBundle, decompressPageBundle } from './serialization-cloud-core.js';
import { interpolatedTwist } from '../core/stylus-data.js';
import { computeStrokeSeed } from '../../notebook/render/pencil-grain.js';

function packed(rotations, attrs = {}) {
  const points = rotations.map((twist,i) => ({
    x: 103.312 + i, y: 181.713, twist, pressure: 0.5, pointerType: 'pen'
  }));
  return packStroke({ tool: 'pen', color: '#222222', size: 3, points, ...attrs });
}

test('absent, constant and variable rotation share a page, with and without text', async () => {
  const inputs = [packed([0,0]), packed([35,35]), packed([359,0,1]), packed([0,42])];
  const payload = inputs.map(prepareCloudStrokePayload);
  assert.equal('twist' in inputs[0], false);
  assert.equal('twist' in payload[0], false);
  assert.equal(payload[1].twist, 35);
  assert.notEqual(payload[2].twist.buffer, inputs[2].twist.buffer);
  for (const boxes of [[], [{ text: 'Prova', x: 11, y: 23, width: 180, height: 50 }]]) {
    const data = await compressPageBundle(payload, boxes);
    const {strokes, textBoxes} = await decompressPageBundle(data);
    assert.equal(textBoxes.length, boxes.length);
    assert.deepEqual(strokes.map(s => s.twist), inputs.map(s => s.twist));
    assert.deepEqual(unpackStroke(strokes[2]).points.map(p => p.twist ?? 0), [359,0,1]);
    await assert.rejects(decompressPageBundle(gzipSync(gunzipSync(data).subarray(0,-1))), /rotazione/);
  }
  assert.equal(interpolatedTwist(350,10,0.5), 0);
  assert.equal(interpolatedTwist(10,350,0.25), 5);
});

test('pencil retains grain seed across local repacking and cloud quantization', async () => {
  for (const extra of [{}, { grainSeed: 0 }, { grainSeed: 4294967295 }]) {
    const s = packed([0,0], {tool: 'pencil', ...extra});
    const seed = computeStrokeSeed(unpackStroke(s));
    const cloud = await decompressPageBundle(await compressPageBundle([prepareCloudStrokePayload(s)]));
    const out = unpackStroke(cloud.strokes[0]);
    assert.notEqual(out.points[0].x, unpackStroke(s).points[0].x);
    assert.equal(computeStrokeSeed(out), seed);
    assert.equal(packStroke(out).grainSeed, seed);
  }
});
