// Run from the repository root with node scripts/cad/bench-drag.mjs.
// Optionally supply the folder of a second checkout's parametric demo.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const current = new URL('../../src/notebook/tools/cad/parametric/', import.meta.url);
const directories = process.argv[2] ? [pathToFileURL(resolve(process.argv[2]) + '/'), current] : [current];
const percentile = (values, p) => +values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(4);

function createScene(m, count, connected) {
  const s = m.createSketch();
  let prev;
  for (let i = 0; i < count; i++) {
    const a = connected && prev ? prev : m.addPoint(s, i * 160, 0);
    const b = m.addPoint(s, a.x + 120, 0);
    const seg = m.addSegment(s, a.id, b.id);
    if (!connected || !i) m.addConstraint(s, { type: 'fixed', p: a.id, x: a.x, y: a.y });
    m.addConstraint(s, { type: 'length', seg: seg.id, value: 120 });
    prev = b;
  }
  return s;
}

for (const dir of directories) {
  const m = await import(new URL('model.js', dir));
  const solver = await import(new URL('solver.js', dir));
  console.log(dir.href);
  for (const [count, connected] of [[1, false], [10, false], [40, false], [10, true], [40, true]]) {
    const times = [], startTimes = [];
    let maxLengthError = 0, failed = 0;
    for (let run = 0; run < 3; run++) {
      const s = createScene(m, count, connected);
      const pointId = s.points[1].id;
      const start = performance.now();
      const session = solver.beginSketchDrag?.(s, pointId);
      startTimes.push(performance.now() - start);
      if (solver.beginSketchDrag) assert.ok(session);
      for (let i = -20; i < 80; i++) {
        const y = 60 * Math.sin(i * 0.1);
        const t = performance.now();
        const result = session ? session.move(130, y) : solver.solveSketch(s, {
          drag: { pointId, x: 130, y, weight: 0.16 }, softAnchor: true, maxIter: 32
        });
        if (i < 0) continue;
        times.push(performance.now() - t);
        if (!result.converged) failed++;
        for (const seg of s.segments) maxLengthError = Math.max(maxLengthError, Math.abs(m.segmentLength(s, seg) - 120));
      }
      session?.finish();
      assert.ok(s.points[1].y > 10, 'dragged endpoint did not follow the cursor');
      if (!connected) assert.ok(s.points.slice(2).every(p => p.y === 0));
    }
    console.log(JSON.stringify({ count, connected, samples: times.length,
      setupMedianMs: percentile(startTimes, 0.5), medianMs: percentile(times, 0.5), p95Ms: percentile(times, 0.95),
      failed, maxLengthError }));
  }
}
