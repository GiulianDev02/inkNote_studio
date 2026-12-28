import { findImplicationArrowTarget } from './arrow-recognition.js';
import { recognizeMathMultiStroke } from './math-greek-recognition.js';
import { matchUserSymbolProfile } from './user-symbol-profile.js';
import { resolveRecognitionPhysScale } from './recognition-scale.js';
import { getRawStrokeBBox, bboxesOverlap } from '../../render/stroke-geometry.js';

// Keep the two small canonical bars out of the notebook and out of the
// candidate list for unrelated arrows. The text box remains editable as usual.
export function createEqualsMemory() {
  let recent;
  function clear() { recent = null; }

  function remember(page, box, stroke, result, now = performance.now()) {
    const other = result.updates?.[0]?.points || result.extraHeads?.[0]?.points;
    if (!other?.length || !result.strokePoints?.length || box.text !== '=') return clear();
    recent = {
      owner: new WeakSet([page, box]), snapshot: { ...box }, tool: stroke.tool,
      count: page.strokes.length, expires: now + 1500,
      bars: [other, result.strokePoints].map((points, origIndex) => ({
        points, postBaked: true, origIndex, origLen: points.length
      }))
    };
  }

  function take(page, stroke, opts, profile, now = performance.now()) {
    const item = recent;
    clear();
    if (!item || now > item.expires || !item.owner.has(page)) return null;
    const box = page.textBoxes?.at(-1);
    if (!item.owner.has(box) || !box.isSymbol || item.count !== page.strokes.length ||
        item.tool !== stroke.tool || box.color !== stroke.color ||
        Object.keys(item.snapshot).some(k => item.snapshot[k] !== box[k])) return null;

    const { bars } = item;
    const area = getRawStrokeBBox(stroke);
    const physScale = resolveRecognitionPhysScale(opts);
    const bar = getRawStrokeBBox(bars[0]);
    if (!area || !bar || !bboxesOverlap(area, bar, 12 / physScale)) return null;
    const pts = stroke.points;
    const arrow = 'implication_arrow', slash = 'not_equal_3stroke';
    let kind;
    const direction = findImplicationArrowTarget(pts, bars, opts);
    if (direction && direction.chevron.tip.x > (bar.minX + bar.maxX) / 2) {
      kind = arrow;
    } else if (recognizeMathMultiStroke(pts, bars, opts)?.id === slash) {
      kind = slash;
    }
    // With Replace, require the personal three-stroke example as well.
    // A handwritten third stroke can also complete an Add example.
    if (!kind || profile?.symbols?.[kind]?.mode === 'replace') {
      const symbols = {};
      for (const id of [arrow, slash]) {
        const entry = profile?.symbols?.[id];
        if (entry && (!kind || kind === id)) symbols[id] = entry;
      }
      const match = matchUserSymbolProfile(pts, bars, { symbols }, {
        allowGreek: false, requiredStrokeCount: 3, physScale, ambiguityMargin: 0.012
      });
      kind = match?.id;
    }
    if (!kind) return null;
    const symbol = kind === arrow ? '⇒' : '≠';
    return {
      matched: true, kind, symbolText: symbol, symbolCategory: 'math',
      strokePoints: pts, previousEquals: box, bars,
      toast: [kind === arrow ? 'Forma: Di conseguenza (⇒)' : 'Simbolo: Diverso (≠)', symbol]
    };
  }

  function retainPage(page) {
    if (recent && !recent.owner.has(page)) clear();
  }

  return { remember, take, clear, retainPage };
}
