// Offline regression probe. Supply the same local PenDigits folder as eval-vector.mjs.
import { loadDigits } from './pendigits.mjs';
import { runReleaseRecognitionCore } from '../../src/notebook/tools/shapes/release-recognition-core.js';
import { buildCanonicalSymbolGeometry } from '../../src/notebook/tools/shapes/math-greek-recognition.js';
import { upsertUserSymbolSample } from '../../src/notebook/tools/shapes/user-symbol-profile.js';
import { createDigitModel } from '../../src/notebook/tools/shapes/vector/digits.js';

const ids = ['brace_left', 'brace_right', 'bracket_left', 'bracket_right', 'paren_left', 'paren_right'];
const paths = ids.map(id => buildCanonicalSymbolGeometry(id, { minX: 0, minY: 0, w: 18, h: 70 }).points);
const digits = loadDigits(process.argv[2], 'tes').filter(i => i.paths.length === 1).map(({ paths: [points], label }) => {
  const ys = points.map(p => p.y);
  const height = Math.max(...ys) - Math.min(...ys);
  if (!(height > 0)) throw new Error('Empty digit');
  return { label, points: points.map(p => ({ x: p.x * 60 / height, y: p.y * 60 / height })) };
});

// Variations of the templates are a control against rejecting every bracket,
// not independent handwriting or a measurement of general accuracy.
function* controls() {
  for (const [i, id] of ids.entries()) {
    for (const angle of [0, 8, -12]) for (const width of [0.85, 1, 1.15]) for (const size of [0.5, 1, 1.5]) {
      const a = angle * Math.PI / 180;
      const points = paths[i].map(({ x, y }, j) => ({
        x: size * (width * x * Math.cos(a) - y * Math.sin(a) + 0.4 * Math.cos(j)),
        y: size * (width * x * Math.sin(a) + y * Math.cos(a) + 0.4 * Math.sin(j))
      }));
      yield { id, points };
      yield { id, points: points.slice().reverse() };
    }
  }
}

for (const mode of ['none', 'add', 'replace']) {
  const userProfile = mode === 'none' ? null : ids.reduce((p, id, i) =>
    upsertUserSymbolSample(p, id, [paths[i]], mode), null);
  const predictDigit = createDigitModel();
  const read = (rawPoints, mixed = false) => runReleaseRecognitionCore({
    rawPoints, numericPoints: rawPoints, userProfile, predictDigit: mixed ? predictDigit : null,
    flags: { allowMath: true, allowLines: false, allowGreek: mixed, allowNumbers: mixed }
  });
  let falseBrackets = 0, mixedFalseBrackets = 0, mixedCorrectDigits = 0;
  for (const { label, points } of digits) {
    if (ids.includes(read(points).kind)) falseBrackets++;
    const result = read(points, true);
    if (ids.includes(result.kind)) mixedFalseBrackets++;
    if (result.symbolText === label) mixedCorrectDigits++;
  }
  let positive = 0, correct = 0, wrong = 0;
  for (const { id, points } of controls()) {
    const result = read(points);
    positive++;
    if (result.kind === id) correct++;
    else if (result.matched) wrong++;
  }
  console.log({ mode, digits: digits.length, falseBrackets, mixedFalseBrackets, mixedCorrectDigits,
    positive, correct, wrong, missed: positive - correct - wrong });
}
