import { buildCanonicalDigitGeometry } from '../../src/notebook/tools/shapes/number-recognition.js';
import { buildCanonicalSymbolGeometry } from '../../src/notebook/tools/shapes/math-greek-recognition.js';
import { loadDigits } from './pendigits.mjs';
import { describe } from '../../src/notebook/tools/shapes/vector/features.js';
let seed = 20261228;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}

const rows = [];
function add(paths, label, vary) {
  const skew = 0.44 * (random() - 0.5), angle = 0.36 * (random() - 0.5);
  const sx = 0.82 + 0.36 * random();
  const result = describe(vary ? paths.map(points => points.map(({ x, y }) => ({
    x: sx * x + (skew - angle) * y + random() * 2, y: y + angle * x + random() * 2
  }))) : paths);
  if (result) rows.push(Buffer.from(new Float32Array([Number(label), ...result]).buffer));
}
for (const { paths, label } of loadDigits(process.argv[2], 'tra')) {
  for (let i = 0; i < 10; i++) add(paths, label, i !== 0);
}
// Background class for accidental marks, scribbles, crosses and open polylines.
for (let i = 0; i < 5000; i++) {
  const n = 3 + Math.floor(random() * 6);
  const line = Array.from({ length: n }, (_, j) => ({
    x: random() * 200, y: i % 2 ? random() * 200 : j * 200 / (n - 1)
  }));
  add(i % 5 ? [line] : [[line[0], line[1]], [line[2], line.at(-1), line[0]]], 10, true);
}
// Include printed and multi-stroke forms in the general model. Geometry
// here generates training examples only, never a second runtime prediction.
for (let i = 0; i < 128; i++) {
  const box = { minX: 0, minY: 0, w: 70 + 90 * random(), h: 180 };
  for (let n = 0; n < 10; n++) {
    const { points } = buildCanonicalDigitGeometry('digit_' + n, box);
    add([points], n, true);
    if ([4, 5, 7].includes(n)) {
      const pair = buildCanonicalDigitGeometry('digit_' + n + '_2stroke', box);
      add([pair.points, pair.extraHeads[0].points], n, true);
    }
  }
  add([[{ x: 0, y: 0 }, { x: 0, y: 180 }]], 1, i % 2 === 0);
  for (const hook of [0, 20, 45, 70]) {
    add([[{ x: -hook, y: 42 }, { x: 0, y: 0 }, { x: 0, y: 180 }]], 1, true);
  }
  for (const id of ['bracket_right', 'bracket_left', 'integral', 'paren_right', 'paren_left']) {
    add([buildCanonicalSymbolGeometry(id, box).points], 10, true);
  }
  add([[0, 1, 0, 1, 0].map((x, j) => ({ x: x * box.w, y: j * 45 }))], 10, true);
}
process.stdout.write(Buffer.concat(rows));
