/**
 * @module features/history/history-delta
 *
 * Logica pura (zero DOM / zero store globale) per la cronologia Undo/Redo
 * basata su delta bidirezionali per tratto invece di snapshot completi di pagina.
 *
 * Ogni pagina memorizza:
 *   - `base`: snapshot iniziale compatto (`strokes` packed, `textBoxes`, aspetto pagina)
 *   - `stack`: array di passi dove `stack[0]` e' il riferimento alla base e ogni passo
 *     successivo memorizza solo il diff minimo (`removed`/`added`, `textBoxesDiff`, `appearanceDiff`).
 */

function _sameInkParams(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.lightMul === b.lightMul &&
    a.heavyMul === b.heavyMul &&
    a.curve === b.curve &&
    a.speedWeight === b.speedWeight
  );
}

function _sameTypedArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function arePackedStrokesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.tool !== b.tool ||
    a.color !== b.color ||
    a.size !== b.size ||
    a.opacity !== b.opacity ||
    a.style !== b.style ||
    a.count !== b.count ||
    a.smoothing !== b.smoothing ||
    a.smoothingAlgorithm !== b.smoothingAlgorithm ||
    a.curveInterpolation !== b.curveInterpolation ||
    a.curveTension !== b.curveTension ||
    a.captureScale !== b.captureScale ||
    a.widthScale !== b.widthScale ||
    Boolean(a.isShape) !== Boolean(b.isShape) ||
    Boolean(a.postBaked) !== Boolean(b.postBaked) ||
    Boolean(a.cumulativeOverlap) !== Boolean(b.cumulativeOverlap) ||
    !_sameInkParams(a.inkParams, b.inkParams)
  ) {
    return false;
  }
  return _sameTypedArray(a.packed, b.packed);
}

export function computeStrokeArrayDiff(prevStrokes, nextStrokes) {
  const prev = Array.isArray(prevStrokes) ? prevStrokes : [];
  const next = Array.isArray(nextStrokes) ? nextStrokes : [];
  const prevLen = prev.length;
  const nextLen = next.length;

  let prefixLen = 0;
  const minLen = prevLen < nextLen ? prevLen : nextLen;
  while (prefixLen < minLen && arePackedStrokesEqual(prev[prefixLen], next[prefixLen])) {
    prefixLen++;
  }

  if (prefixLen === prevLen && prefixLen === nextLen) {
    return null;
  }

  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    arePackedStrokesEqual(prev[prevLen - 1 - suffixLen], next[nextLen - 1 - suffixLen])
  ) {
    suffixLen++;
  }

  return {
    prefixLen,
    suffixLen,
    removed: prev.slice(prefixLen, prevLen - suffixLen),
    added: next.slice(prefixLen, nextLen - suffixLen)
  };
}

export function applyStrokeDiffForward(prevStrokes, diff) {
  const prev = Array.isArray(prevStrokes) ? prevStrokes : [];
  if (!diff) return prev.slice();
  const tailStart = prev.length - diff.suffixLen;
  const out = [];
  for (let i = 0; i < diff.prefixLen; i++) out.push(prev[i]);
  for (let i = 0; i < diff.added.length; i++) out.push(diff.added[i]);
  for (let i = tailStart; i < prev.length; i++) out.push(prev[i]);
  return out;
}

export function applyStrokeDiffBackward(nextStrokes, diff) {
  const next = Array.isArray(nextStrokes) ? nextStrokes : [];
  if (!diff) return next.slice();
  const tailStart = next.length - diff.suffixLen;
  const out = [];
  for (let i = 0; i < diff.prefixLen; i++) out.push(next[i]);
  for (let i = 0; i < diff.removed.length; i++) out.push(diff.removed[i]);
  for (let i = tailStart; i < next.length; i++) out.push(next[i]);
  return out;
}

function _cloneAppearance(snap) {
  return {
    bgPattern: snap.bgPattern,
    paperColor: snap.paperColor || null,
    patternColor: snap.patternColor || null,
    showMargins: snap.showMargins !== false
  };
}

function _sameAppearance(a, b) {
  return (
    a.bgPattern === b.bgPattern &&
    (a.paperColor || null) === (b.paperColor || null) &&
    (a.patternColor || null) === (b.patternColor || null) &&
    (a.showMargins !== false) === (b.showMargins !== false)
  );
}

function _sameTextBoxes(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function createHistoryDeltaStep(prevSnap, nextSnap) {
  const strokeDiff = computeStrokeArrayDiff(prevSnap.strokes, nextSnap.strokes);
  const prevText = Array.isArray(prevSnap.textBoxes) ? prevSnap.textBoxes : [];
  const nextText = Array.isArray(nextSnap.textBoxes) ? nextSnap.textBoxes : [];
  const textBoxesDiff = _sameTextBoxes(prevText, nextText)
    ? null
    : { prev: prevText, next: nextText };

  const prevApp = _cloneAppearance(prevSnap);
  const nextApp = _cloneAppearance(nextSnap);
  const appearanceDiff = _sameAppearance(prevApp, nextApp)
    ? null
    : { prev: prevApp, next: nextApp };

  return {
    kind: 'delta',
    pageId: nextSnap.pageId,
    pageIndex: nextSnap.pageIndex,
    strokeDiff,
    textBoxesDiff,
    appearanceDiff,
    _hash: nextSnap._hash
  };
}

export function applyHistoryDeltaForward(prevSnap, step) {
  if (!step || step.kind !== 'delta') return prevSnap;
  const app = step.appearanceDiff ? step.appearanceDiff.next : _cloneAppearance(prevSnap);
  return {
    pageId: step.pageId !== undefined ? step.pageId : prevSnap.pageId,
    pageIndex: step.pageIndex !== undefined ? step.pageIndex : prevSnap.pageIndex,
    strokes: applyStrokeDiffForward(prevSnap.strokes, step.strokeDiff),
    textBoxes: step.textBoxesDiff ? step.textBoxesDiff.next : prevSnap.textBoxes,
    bgPattern: app.bgPattern,
    paperColor: app.paperColor,
    patternColor: app.patternColor,
    showMargins: app.showMargins,
    _hash: step._hash
  };
}

export function createDeltaHistoryEntry(baseSnap) {
  return {
    base: baseSnap,
    stack: [{ kind: 'base', _hash: baseSnap._hash }],
    index: 0
  };
}

export function materializeHistorySnapshotAt(entry, targetIndex) {
  if (!entry || !entry.base || !Array.isArray(entry.stack) || entry.stack.length === 0) {
    return null;
  }
  const idx = Math.max(0, Math.min(targetIndex, entry.stack.length - 1));
  let snap = entry.base;
  for (let i = 1; i <= idx; i++) {
    snap = applyHistoryDeltaForward(snap, entry.stack[i]);
  }
  return snap;
}

export function pushDeltaHistorySnapshot(entry, nextSnap, maxSteps = 20) {
  if (!entry || !entry.base) {
    return createDeltaHistoryEntry(nextSnap);
  }
  if (entry.index < entry.stack.length - 1) {
    entry.stack = entry.stack.slice(0, entry.index + 1);
  }
  const prevSnap = materializeHistorySnapshotAt(entry, entry.index);
  const delta = createHistoryDeltaStep(prevSnap, nextSnap);
  entry.stack.push(delta);
  while (entry.stack.length > Math.max(1, maxSteps) && entry.stack.length > 1) {
    entry.base = applyHistoryDeltaForward(entry.base, entry.stack[1]);
    entry.stack.splice(1, 1);
    entry.stack[0] = { kind: 'base', _hash: entry.base._hash };
  }
  entry.index = entry.stack.length - 1;
  return entry;
}

export function replaceDeltaHistorySnapshotAt(entry, targetIndex, updatedSnap) {
  if (!entry || !entry.base || !Array.isArray(entry.stack)) return false;
  if (targetIndex < 0 || targetIndex >= entry.stack.length) return false;
  if (targetIndex === 0) {
    entry.base = updatedSnap;
    entry.stack[0] = { kind: 'base', _hash: updatedSnap._hash };
    return true;
  }
  const prevSnap = materializeHistorySnapshotAt(entry, targetIndex - 1);
  entry.stack[targetIndex] = createHistoryDeltaStep(prevSnap, updatedSnap);
  return true;
}
