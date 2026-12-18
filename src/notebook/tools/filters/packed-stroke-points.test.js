import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PACKED_WORKER_POINT_STRIDE,
  packStrokePointsToFloat32,
  unpackStrokePointsFromFloat32
} from './packed-stroke-points.js';

describe('tools/filters/packed-stroke-points: transferable Float32Array round-trip', () => {
  it('round-trips coordinates, pressure, tilt, speed, pointerType, twist, and relative timestamps accurately', () => {
    const pts = [
      { x: 12.5, y: 24.25, pressure: 0.35, tiltX: -12, tiltY: 8, speed: 1.5, pointerType: 'pen', twist: 95, timeStamp: 1700000000100 },
      { x: 18.75, y: 31.5, pressure: 0.8, tiltX: 0, tiltY: 0, speed: 2.25, pointerType: 'touch', timeStamp: 1700000000116 },
      { x: 25, y: 40, pressure: 0.5, tiltX: 5, tiltY: -3, speed: 0, pointerType: 'mouse', twist: -30, timeStamp: 0 }
    ];
    const { packedPoints, pointCount, baseTsMs } = packStrokePointsToFloat32(pts);
    assert.equal(pointCount, 3);
    assert.equal(packedPoints.length, 3 * PACKED_WORKER_POINT_STRIDE);
    assert.equal(baseTsMs, 1700000000100);

    const decoded = unpackStrokePointsFromFloat32(packedPoints, pointCount, baseTsMs);
    assert.equal(decoded.length, 3);
    assert.equal(decoded[0].x, 12.5);
    assert.equal(decoded[0].y, 24.25);
    assert.ok(Math.abs(decoded[0].pressure - 0.35) < 1e-6);
    assert.equal(decoded[0].pointerType, 'pen');
    assert.equal(decoded[0].twist, 95);
    assert.equal(decoded[0].timeStamp, 1700000000100);
    assert.equal(decoded[1].pointerType, 'touch');
    assert.equal('twist' in decoded[1], false);
    assert.equal(decoded[1].timeStamp, 1700000000116);
    assert.equal(decoded[2].pointerType, 'mouse');
    assert.equal(decoded[2].twist, 330);
    assert.equal(decoded[2].timeStamp, 0);
  });

  it('handles empty inputs safely', () => {
    const empty = packStrokePointsToFloat32([]);
    assert.equal(empty.pointCount, 0);
    assert.equal(empty.packedPoints.length, 0);
    assert.deepEqual(unpackStrokePointsFromFloat32(empty.packedPoints, 0, 0), []);
  });
});
