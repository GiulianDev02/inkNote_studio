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
    a.pointFormat !== b.pointFormat || a.stride !== b.stride ||
    a.pointer !== b.pointer || a.fixedTiltX !== b.fixedTiltX || a.fixedTiltY !== b.fixedTiltY ||
    a.fixedTwist !== b.fixedTwist || !_sameTypedArray(a.twist, b.twist) ||
    a.smoothing !== b.smoothing ||
    a.smoothingAlgorithm !== b.smoothingAlgorithm ||
    a.curveInterpolation !== b.curveInterpolation ||
    a.curveTension !== b.curveTension ||
    a.captureScale !== b.captureScale ||
    a.widthScale !== b.widthScale ||
    Boolean(a.isShape) !== Boolean(b.isShape) ||
    a.cadGeometry !== b.cadGeometry ||
    a.cadDimOffset !== b.cadDimOffset ||
    a.grainSeed !== b.grainSeed ||
    a.pencilHardness !== b.pencilHardness ||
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

function _cloneAppearance(snap) {
  return {
    ...(snap.cadScale !== undefined ? { cadScale: snap.cadScale } : {}),
    bgPattern: snap.bgPattern,
    paperColor: snap.paperColor || null,
    patternColor: snap.patternColor || null,
    showMargins: snap.showMargins !== false
  };
}

function _sameAppearance(a, b) {
  return (
    a.cadScale === b.cadScale &&
    a.bgPattern === b.bgPattern &&
    (a.paperColor || null) === (b.paperColor || null) &&
    (a.patternColor || null) === (b.patternColor || null) &&
    (a.showMargins !== false) === (b.showMargins !== false)
  );
}

function _sameTextBoxItem(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if (va && vb && typeof va === 'object' && typeof vb === 'object') {
      if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
      continue;
    }
    return false;
  }
  return true;
}

function _sameTextBoxes(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!_sameTextBoxItem(a[i], b[i])) return false;
  }
  return true;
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
    ...(prevSnap.inkCad !== nextSnap.inkCad ? { inkCad: nextSnap.inkCad ?? null } : {}),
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
    ...(step.inkCad !== undefined ? { inkCad: step.inkCad }
      : prevSnap.inkCad !== undefined ? { inkCad: prevSnap.inkCad } : {}),
    ...(app.cadScale !== undefined ? { cadScale: app.cadScale } : {}),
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

export function pushDeltaHistorySnapshot(entry, nextSnap, maxSteps = 50, prevSnapOverride = null) {
  if (!entry || !entry.base) {
    return createDeltaHistoryEntry(nextSnap);
  }
  if (entry.index < entry.stack.length - 1) {
    entry.stack = entry.stack.slice(0, entry.index + 1);
  }
  const prevSnap = prevSnapOverride || materializeHistorySnapshotAt(entry, entry.index);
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

const DEFAULT_PACKED_STRIDE = 7;
const MAX_INCREMENTAL_DIRTY_STROKES = 64;

export function computePackedStrokeBBox(packedStroke, stride = DEFAULT_PACKED_STRIDE) {
  if (packedStroke?.pointFormat === 2) stride = packedStroke.stride;
  const packed = packedStroke?.packed;
  const count = packedStroke?.count != null
    ? (packedStroke.count | 0)
    : (packed ? ((packed.length / stride) | 0) : 0);
  if (!packed || count <= 0 || packed.length < count * stride) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const off = i * stride;
    const x = packed[off];
    const y = packed[off + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, maxX, minY, maxY };
}

function _defaultStrokePad(stroke) {
  const size = Number.isFinite(stroke?.size) && stroke.size > 0 ? stroke.size : 3;
  return stroke?.tool === 'highlighter'
    ? Math.max(28, size * 3 + 12)
    : Math.max(28, size * 4.5 + 16);
}

export function computeStrokePatchDirtyRect(
  removedStrokes,
  addedStrokes,
  { stride = DEFAULT_PACKED_STRIDE, padFn = null, maxChangedStrokes = MAX_INCREMENTAL_DIRTY_STROKES } = {}
) {
  const rem = Array.isArray(removedStrokes) ? removedStrokes : [];
  const add = Array.isArray(addedStrokes) ? addedStrokes : [];
  const total = rem.length + add.length;
  if (total === 0 || total > maxChangedStrokes) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const resolvePad = typeof padFn === 'function' ? padFn : _defaultStrokePad;

  const mergeList = (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const box = computePackedStrokeBBox(s, stride);
      if (!box) return false;
      const pad = resolvePad(s);
      if (box.minX - pad < minX) minX = box.minX - pad;
      if (box.maxX + pad > maxX) maxX = box.maxX + pad;
      if (box.minY - pad < minY) minY = box.minY - pad;
      if (box.maxY + pad > maxY) maxY = box.maxY + pad;
    }
    return true;
  };

  if (!mergeList(rem) || !mergeList(add)) return null;
  if (!Number.isFinite(minX)) return null;
  return { minX, maxX, minY, maxY };
}

export function applyStrokeDiffToLiveArray(liveStrokes, diff, unpackFn) {
  const prev = Array.isArray(liveStrokes) ? liveStrokes : [];
  if (!diff) return prev.slice();
  const tailStart = prev.length - diff.suffixLen;
  if (diff.prefixLen < 0 || diff.suffixLen < 0 || tailStart < diff.prefixLen) {
    return null;
  }
  const out = new Array(diff.prefixLen + diff.added.length + diff.suffixLen);
  let w = 0;
  for (let i = 0; i < diff.prefixLen; i++) out[w++] = prev[i];
  for (let i = 0; i < diff.added.length; i++) out[w++] = unpackFn(diff.added[i]);
  for (let i = tailStart; i < prev.length; i++) out[w++] = prev[i];
  return out;
}

export function computeIncrementalRestoreInfo(prevSnap, nextSnap, { stride = DEFAULT_PACKED_STRIDE, padFn = null } = {}) {
  if (!prevSnap || !nextSnap) {
    return { canApplyIncrementally: false, strokesChanged: true, diff: null, dirtyRect: null, textBoxesChanged: true };
  }
  const diff = computeStrokeArrayDiff(prevSnap.strokes, nextSnap.strokes);
  const textBoxesChanged = !_sameTextBoxes(prevSnap.textBoxes || [], nextSnap.textBoxes || []);
  if (!diff) {
    return {
      canApplyIncrementally: true,
      strokesChanged: false,
      diff: null,
      dirtyRect: null,
      textBoxesChanged
    };
  }
  const dirtyRect = textBoxesChanged
    ? null
    : computeStrokePatchDirtyRect(diff.removed, diff.added, { stride, padFn });
  return {
    canApplyIncrementally: true,
    expectedPrevLength: Array.isArray(prevSnap.strokes) ? prevSnap.strokes.length : 0,
    strokesChanged: true,
    diff,
    dirtyRect,
    textBoxesChanged
  };
}
