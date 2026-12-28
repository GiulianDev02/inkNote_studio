// Original synthetic pen paths on a 10 x 16 grid. These are deliberately
// independent of InkNote's templates. A slash means a pen lift.
import { buildCanonicalDigitGeometry } from '../../src/notebook/tools/shapes/number-recognition.js';
import { createEmptyUserSymbolProfile, upsertUserSymbolSample } from '../../src/notebook/tools/shapes/user-symbol-profile.js';

const paths = [
  '6,0 3,1 1,4 0,10 1,14 4,16 7,15 9,12 10,6 9,2 6,0',
  '0,5 6,0 6,16',
  '0,4 2,1 5,0 8,1 10,4 9,7 6,10 0,16 10,16',
  '0,2 3,0 7,0 9,2 9,5 7,7 4,8 8,8 10,11 9,14 6,16 2,16 0,14',
  '8,16 8,0 0,11 10,11',
  '10,0 2,0 1,8 4,6 8,7 10,10 9,14 6,16 2,15 0,13',
  '9,1 6,0 3,2 1,6 0,11 2,15 5,16 8,15 10,12 9,9 6,8 3,8 0,11',
  '0,0 10,0 6,7 3,16',
  '5,8 2,6 1,3 3,0 7,0 9,3 8,6 5,8 1,10 0,13 3,16 7,16 10,13 9,10 5,8',
  '9,5 8,1 5,0 2,1 0,5 2,8 6,9 9,6 9,2 9,9 8,13 5,16 1,15'
];
const split = { 4: '6,0 0,10 10,10/7,4 7,16', 5: '2,0 1,8 5,6 9,8 10,12 7,16 2,15 0,13/2,0 10,0',
  7: '0,0 10,0 3,16/2,8 9,8' };

function trace(path) {
  return path.split('/').map(part => {
    const points = [];
    for (const pair of part.split(' ')) {
      const [x, y] = pair.split(',').map(n => Number(n) * 2);
      const a = points.at(-1);
      if (a) {
        const steps = Math.ceil(Math.hypot(x - a.x, y - a.y) / 2);
        for (let j = 1; j < steps; j++) points.push({ x: a.x + (x - a.x) * j / steps, y: a.y + (y - a.y) * j / steps });
      }
      points.push({ x, y });
    }
    return points;
  });
}

function glyph(char, style) {
  if (char === '.') return [[{ x: 0, y: 32 }]];
  if (char === ',') return trace('1,15 0,18');
  if (style === 'canonical') return [buildCanonicalDigitGeometry('digit_' + char, { minX: 0, minY: 0, w: 22, h: 34 }).points];
  return trace((style === 'split' && split[char]) || paths[char]);
}

// Calibration uses clean examples. Probes use a different shear, scale,
// spacing and periodic coordinate perturbation, never the clean example.
export function calibration() {
  let profile = createEmptyUserSymbolProfile();
  for (const d of '0123456789') {
    for (const style of split[d] ? ['single', 'split'] : ['single']) {
      profile = upsertUserSymbolSample(profile, 'digit_' + d, glyph(d, style), 'add');
    }
  }
  return profile;
}

const angles = { horizontal: [0, 0], across: [45, 0], parallel: [45, 45],
  oblique: [45, 37], descending: [-65, -65], vertical: [90, -90], upright: [45, 45] };
const rad = deg => deg * Math.PI / 180;

function sample(label, style, orientation, zoom, invalid = false) {
  const [line, angle] = angles[orientation];
  const c = Math.cos(rad(angle)), s = Math.sin(rad(angle));
  const strokes = [];
  let cursor = 0;
  for (const char of label) {
    for (const path of glyph(char, style)) {
      const points = path.map(({ x, y }, i) => {
        if (style !== 'canonical') {
          x = 0.94 * x + 0.1 * (16 - y) + 0.44 * Math.sin(i + cursor);
          y = 1.04 * y + 0.35 * Math.cos(i * 0.8);
        }
        const u = orientation === 'upright' ? 0 : x - 10;
        const v = orientation === 'upright' ? 0 : y - 16;
        return { x: 220 + ((cursor + u) * c - v * s + x - 10 - u) / zoom,
          y: 330 + ((cursor + u) * s + v * c + y - 16 - v) / zoom };
      });
      strokes.push({ points });
    }
    cursor += /[.,]/.test(char) ? 11 : 29;
  }
  const kind = invalid ? 'invalid' : label.length === 1 ? 'single' : /[.,]/.test(label) ? 'decimal' : 'integer';
  return { label, expected: invalid ? null : label.replace('.', ','), kind, style, orientation,
    zoom, angle: rad(line), strokes };
}

export function corpus() {
  const cases = [];
  for (const zoom of [2, 3, 4]) {
    for (const orientation of Object.keys(angles)) {
      for (const style of ['canonical', 'perturbed', 'split']) {
        const labels = style === 'split' ? ['4', '5', '7', '475', '47,5', '5.04']
          : [...'123456789', '10', '208', '369', '123,5', '123.5', '0,75', '80,06', '4,50'];
        for (const label of labels) {
          if (orientation === 'upright' && label.length === 1) continue;
          cases.push(sample(label, style, orientation, zoom));
        }
      }
      for (const label of ['0', '12,', ',12', '1..2', '1,2.3', '0.0']) {
        cases.push(sample(label, 'canonical', orientation, zoom, true));
      }
      for (const [label, path] of [['cross', '0,0 10,16/10,0 0,16'], ['zigzag', '0,0 10,4 0,8 10,12 0,16']]) {
        const item = sample('1', 'canonical', orientation, zoom, true);
        item.label = label;
        const a = rad(angles[orientation][1]);
        item.strokes = trace(path).map(ps => ({ points: ps.map(({ x, y }) => ({
          x: (x * Math.cos(a) - y * Math.sin(a)) / zoom,
          y: (x * Math.sin(a) + y * Math.cos(a)) / zoom
        })) }));
        cases.push(item);
      }
    }
  }
  return cases;
}

// Paired control: move only the second stroke of 7 by two recognition pixels
// towards the top of the glyph. Keep these out of the main accuracy counts.
export function crossbarPairs(cases) {
  return cases.filter(item => item.style === 'split' && ['475', '47,5'].includes(item.label) &&
    ['horizontal', 'parallel', 'descending'].includes(item.orientation)).map(item => {
    const raised = structuredClone(item);
    for (const pt of raised.strokes[3].points) {
      pt.x += 2 * Math.sin(item.angle) / item.zoom;
      pt.y -= 2 * Math.cos(item.angle) / item.zoom;
    }
    return { item, raised };
  });
}
