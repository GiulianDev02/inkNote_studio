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
  for (let i = 0; i < 6; i++) add(paths, label, i !== 0);
}
// Background class for accidental marks, scribbles, crosses and open polylines.
for (let i = 0; i < 5000; i++) {
  const n = 3 + Math.floor(random() * 6);
  const line = Array.from({ length: n }, (_, j) => ({
    x: random() * 200, y: i % 2 ? random() * 200 : j * 200 / (n - 1)
  }));
  add(i % 5 ? [line] : [[line[0], line[1]], [line[2], line.at(-1), line[0]]], 10, true);
}
process.stdout.write(Buffer.concat(rows));
