import { it } from 'node:test';
import assert from 'node:assert/strict';
import { getEditGeometry, keepEditGeometry, clearEditGeometry } from './edit-geometry.js';
import { translateStrokeInPlace } from './stroke-geometry.js';
import { evictStrokeRenderCaches } from '../editor/page-memory.js';
import { renderFullStroke } from './stroke-renderer.js';

it('bounds geometry by count and cost, refreshes recent entries and rejects oversized paths', () => {
  clearEditGeometry();
  const ids = Array.from({ length: 193 }, () => new Float32Array(2));
  const read = i => getEditGeometry(ids[i], 'key');
  const put = (i, cost = 256) => keepEditGeometry(ids[i], 'key', i, cost);
  for (let i = 0; i < 192; i++) put(i);
  assert.equal(read(0), 0);
  put(192);
  assert.equal(read(0), 0);
  assert.equal(read(1), null);
  clearEditGeometry();
  for (let i = 0; i < 32; i++) put(i, 64000);
  assert.equal(read(0), null);
  assert.equal(read(31), 31);
  put(32, 100000);
  assert.equal(read(32), null);
  clearEditGeometry();
  assert.equal(read(31), null);
});

it('replays the pencil spine exactly, invalidates on curve, translation, scale and page eviction', () => {
  const stroke = {
    tool: 'pencil', size: 3, color: '#242424', opacity: 1, postBaked: true,
    points: Array.from({ length: 40 }, (_, i) => ({
      x: 2 * i, y: 27 + Math.sin(i * 0.3) * 10, pressure: 0.2 + i / 80, tiltX: i, tiltY: -10
    }))
  };
  const stats = {};
  const opts = { platformFamily: 'desktop', curveInterpolation: 'bspline', editStats: stats };
  function draw(reuseEditGeometry) {
    const dots = [];
    const ctx = {
      save() {}, restore() {}, beginPath() {}, fill() {}, moveTo() {},
      arc(x, y, r) { dots.push([x, y, r]); }
    };
    renderFullStroke(ctx, stroke, false, null, { ...opts, reuseEditGeometry });
    return dots;
  }
  const expected = draw(false);
  assert.ok(expected.length);
  assert.deepEqual(draw(true), expected);
  assert.deepEqual(draw(true), expected);
  assert.equal(stats.pencilGeometryHits, 1);
  opts.curveInterpolation = 'catmull-rom';
  assert.deepEqual(draw(true), draw(false));
  translateStrokeInPlace(stroke, 10, -5);
  const moved = draw(true);
  assert.notDeepEqual(moved, expected);
  assert.deepEqual(moved, draw(false));
  opts.captureScale = 4;
  assert.deepEqual(draw(true), draw(false));
  const widths = stroke._renderVectorsCache.widths;
  evictStrokeRenderCaches(stroke);
  assert.equal(stroke._renderVectorsCache, null);
  assert.deepEqual(draw(true), draw(false));
  assert.notEqual(widths, stroke._renderVectorsCache.widths);
  assert.equal(stats.geometryMisses, 5);
  assert.equal(stats.geometryHits, 1);
});
