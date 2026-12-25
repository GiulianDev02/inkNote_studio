import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveActivePipeline } from './pipeline-config.js';
import { createLiveFilter } from './live-filter.js';
import { filterEssentialBatch } from './preprocess.js';
import { fillQuadCircleBatchRibbon } from '../../render/ink-ribbon.js';

test('old settings never opt in to stacked corrections', () => {
  const keys = ['enableCentroidMerge', 'enableBaseMicroJitterFilter', 'enableLandingFix',
    'enableDiagonalWobbleFilter', 'enableLiveFoldbackGuard', 'enableExtendedFoldbackGuard',
    'enableLivePenTailRedraw'];
  const old = Object.fromEntries(keys.map(k => [k, true]));
  const explicit = { ...old, useLegacyLiveFilters: true };
  for (const key of keys) {
    assert.equal(resolveActivePipeline(old, true)[key], false);
    assert.equal(resolveActivePipeline(explicit, false)[key], false);
    assert.equal(resolveActivePipeline(explicit, true)[key], true);
  }
  assert.equal(resolveActivePipeline(old).enablePostSmoothing, true);
  assert.equal(resolveActivePipeline(old).enableDedup, true);
});

test('essential input keeps first pressure and tip independent of batch boundaries', () => {
  const first = Object.freeze({ x: 0, y: 0, _pressureFallback: true });
  const samples = [0, 0.1, 1, 1.2, 1.6].map(x => Object.freeze({ x, y: 0, pressure: 0.4 }));
  const out = [];
  assert.equal(filterEssentialBatch(samples, first, 0.5, true, out), out);
  const once = [...out];
  const a = [...filterEssentialBatch(samples.slice(0, 3), first, 0.5, true, out)];
  assert.deepEqual([...a, ...filterEssentialBatch(samples.slice(3), a.at(-1), 0.5, false, out)], once);
  assert.deepEqual(once.map(p => p.x), [0, 1, 1.6]);
  assert.deepEqual(filterEssentialBatch(samples, first, 0, false, out), samples);
});

test('zero stabilization forwards each real position immediately without allocating XY filters', () => {
  const initialPoint = { x: 1, y: 2, pressure: 0.4, pointerType: 'pen', timeStamp: 10 };
  const filter = createLiveFilter({ initialPoint, essential: true });
  for (let i = 1; i < 10; i++) {
    const p = { ...initialPoint, timeStamp: 10 + i * 4, x: i * 2, y: i % 2, twist: 350 };
    const q = filter.ingestSample(p, { stabilization: 0, pipelineConfig: resolveActivePipeline({}) });
    assert.equal(q.x, p.x);
    assert.equal(q.y, p.y);
    assert.equal(q.twist, 350);
    assert.ok(Number.isFinite(q.speed));
  }
  assert.equal(filter.stabilizer, null);
  assert.equal(filter.positionModeler, null);
  assert.deepEqual(filter.flushPending(), []);
});

test('B-spline can use a buffered neighbour beyond the paint range without drawing it', () => {
  const pts = [{ x: 0, y: 0 }, { x: 25, y: 0 }, { x: 50, y: 30 }];
  const run = (points) => {
    const nodes = [];
    const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, arc(x,y) { nodes.push([x,y]); }, closePath() {}, fill() {} };
    fillQuadCircleBatchRibbon(ctx, points, 1, 2, [2,2,2], 0.22, { smoothness: 0.8, curveInterpolation: 'bspline' });
    return nodes.at(-1);
  };
  assert.deepEqual(run(pts.slice(0,2)), [25,0]);
  const [x,y] = run(pts);
  assert.ok(Math.abs(x - 25) < 0.001 && Math.abs(y - 5) < 0.001);
});
