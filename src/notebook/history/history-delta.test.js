import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyStrokeDiffToLiveArray,
  arePackedStrokesEqual,
  computeIncrementalRestoreInfo,
  computePackedStrokeBBox,
  computeStrokeArrayDiff,
  createDeltaHistoryEntry,
  materializeHistorySnapshotAt,
  pushDeltaHistorySnapshot,
  replaceDeltaHistorySnapshotAt
} from './history-delta.js';

function _stroke(id, color = '#000000') {
  return {
    tool: 'pen',
    color,
    size: 3,
    opacity: 1,
    style: 'solid',
    count: 2,
    packed: new Float32Array([id, 1, 0.5, 0, 0, 1, 0, id + 2, 3, 0.5, 0, 0, 1, 0])
  };
}

function _snap(strokes, { textBoxes = [], bgPattern = 'lined', paperColor = null, patternColor = null, showMargins = true, hash = 1 } = {}) {
  return {
    pageId: 'p1',
    pageIndex: 0,
    strokes,
    textBoxes,
    bgPattern,
    paperColor,
    patternColor,
    showMargins,
    _hash: hash
  };
}

describe('history/history-delta: compact per-stroke delta Undo/Redo storage', () => {
  it('reconstructs exact states across add, erase, modify, branch truncation, and appearance changes', () => {
    const s1 = _stroke(1);
    const s2 = _stroke(2);
    const s3 = _stroke(3);
    const s2Moved = _stroke(20, '#ff0000');

    const entry = createDeltaHistoryEntry(_snap([s1, s2], { hash: 10 }));
    pushDeltaHistorySnapshot(entry, _snap([s1, s2, s3], { hash: 20 }), 20);
    assert.equal(entry.stack[1].strokeDiff.removed.length, 0);
    assert.equal(entry.stack[1].strokeDiff.added.length, 1);

    pushDeltaHistorySnapshot(entry, _snap([s1, s3], { textBoxes: [{ id: 't1', text: 'ciao' }], hash: 30 }), 20);
    pushDeltaHistorySnapshot(entry, _snap([s1, s2Moved, s3], { bgPattern: 'grid', showMargins: false, hash: 40 }), 20);

    assert.equal(materializeHistorySnapshotAt(entry, 0).strokes.length, 2);
    assert.deepEqual(materializeHistorySnapshotAt(entry, 1).strokes.map((s) => s.packed[0]), [1, 2, 3]);
    assert.equal(materializeHistorySnapshotAt(entry, 2).textBoxes[0].text, 'ciao');
    assert.equal(materializeHistorySnapshotAt(entry, 3).bgPattern, 'grid');
    assert.equal(materializeHistorySnapshotAt(entry, 3).showMargins, false);
    assert.equal(materializeHistorySnapshotAt(entry, 3).strokes[1].color, '#ff0000');

    // Branch truncation after undo
    entry.index = 1;
    pushDeltaHistorySnapshot(entry, _snap([s1], { hash: 50 }), 20);
    assert.equal(entry.stack.length, 3);
    assert.equal(materializeHistorySnapshotAt(entry, 2).strokes.length, 1);
    assert.equal(materializeHistorySnapshotAt(entry, 2)._hash, 50);
  });

  it('rebases base snapshot cleanly when exceeding maxSteps and supports in-place post-bake replace', () => {
    const strokes = [_stroke(0)];
    const entry = createDeltaHistoryEntry(_snap([...strokes], { hash: 0 }));
    for (let i = 1; i <= 6; i++) {
      strokes.push(_stroke(i));
      pushDeltaHistorySnapshot(entry, _snap([...strokes], { hash: i }), 4);
    }
    assert.equal(entry.stack.length, 4);
    assert.equal(entry.index, 3);
    assert.equal(materializeHistorySnapshotAt(entry, 0).strokes.length, 4);
    assert.equal(materializeHistorySnapshotAt(entry, 3).strokes.length, 7);

    const baked = _stroke(99, '#0000ff');
    const replaced = replaceDeltaHistorySnapshotAt(entry, 3, _snap([...strokes.slice(0, 6), baked], { hash: 99 }));
    assert.equal(replaced, true);
    assert.equal(materializeHistorySnapshotAt(entry, 3).strokes[6].color, '#0000ff');
    assert.equal(materializeHistorySnapshotAt(entry, 2).strokes[5].packed[0], 5);
  });

  it('stores only changed strokes per step instead of cloning the entire page', () => {
    const base = Array.from({ length: 100 }, (_, i) => _stroke(i));
    const next = [...base, _stroke(100)];
    const diff = computeStrokeArrayDiff(base, next);
    assert.equal(diff.prefixLen, 100);
    assert.equal(diff.suffixLen, 0);
    assert.equal(diff.removed.length, 0);
    assert.equal(diff.added.length, 1);
    assert.equal(arePackedStrokesEqual(base[0], _stroke(0)), true);
  });

  it('computes surgical dirtyRect and preserves unchanged live stroke references during incremental Undo/Redo', () => {
    const s0 = _stroke(10);
    const s1 = _stroke(100);
    const s2 = _stroke(250);
    const prevSnap = _snap([s0, s1, s2]);
    const nextSnap = _snap([s0, s2]);

    const info = computeIncrementalRestoreInfo(prevSnap, nextSnap);
    assert.equal(info.canApplyIncrementally, true);
    assert.equal(info.strokesChanged, true);
    assert.equal(info.textBoxesChanged, false);
    assert.equal(info.dirtyRect.minX < 100, true);
    assert.equal(info.dirtyRect.maxX > 102, true);
    assert.deepEqual(computePackedStrokeBBox(s1), { minX: 100, maxX: 102, minY: 1, maxY: 3 });

    const live0 = { id: 'live0' };
    const live1 = { id: 'live1' };
    const live2 = { id: 'live2' };
    const patched = applyStrokeDiffToLiveArray([live0, live1, live2], info.diff, (p) => ({ unpacked: p.packed[0] }));
    assert.equal(patched.length, 2);
    assert.equal(patched[0], live0);
    assert.equal(patched[1], live2);
  });

  it('detects unchanged and changed flat textBoxes without JSON.stringify mismatches', () => {
    const baseSnap = {
      ..._snap([_stroke(10)]),
      textBoxes: [{ id: 'tb1', text: 'Ciao', x: 10, y: 20, width: 100, height: 40, color: '#000000' }]
    };
    const sameTextSnap = {
      ..._snap([_stroke(10), _stroke(30)]),
      textBoxes: [{ id: 'tb1', text: 'Ciao', x: 10, y: 20, width: 100, height: 40, color: '#000000' }]
    };
    const editedTextSnap = {
      ...sameTextSnap,
      textBoxes: [{ id: 'tb1', text: 'Ciao mondo', x: 10, y: 20, width: 100, height: 40, color: '#000000' }]
    };

    assert.equal(computeIncrementalRestoreInfo(baseSnap, sameTextSnap).textBoxesChanged, false);
    assert.equal(computeIncrementalRestoreInfo(sameTextSnap, editedTextSnap).textBoxesChanged, true);
  });
});
