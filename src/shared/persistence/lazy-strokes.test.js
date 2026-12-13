import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachLazyStrokes,
  isPageStrokesUnpacked,
  peekUnpackedStrokes,
  recompactLazyStrokes
} from './lazy-strokes.js';

test('does not call unpackFn until strokes property is read', () => {
  let unpackCalls = 0;
  const page = { pageId: 'p1' };
  const raw = [{ packed: new Float32Array([1, 2, 0.5, 0, 0, 0, 0]), count: 1 }];

  attachLazyStrokes(page, raw, (items) => {
    unpackCalls++;
    return items.map(() => ({ points: [{ x: 1, y: 2 }] }));
  });

  assert.equal(unpackCalls, 0);
  assert.ok(Object.keys(page).includes('strokes'));
  assert.equal(unpackCalls, 0);

  const firstRead = page.strokes;
  assert.equal(unpackCalls, 1);
  assert.equal(Array.isArray(firstRead), true);
  assert.equal(firstRead.length, 1);

  const secondRead = page.strokes;
  assert.equal(unpackCalls, 1);
  assert.strictEqual(secondRead, firstRead);
});

test('supports mutating returned array and direct reassignment', () => {
  let unpackCalls = 0;
  const page = {};
  attachLazyStrokes(page, [{ id: 'raw1' }], (items) => {
    unpackCalls++;
    return items.map(x => ({ unpacked: x.id }));
  });

  page.strokes.push({ unpacked: 'added' });
  assert.equal(unpackCalls, 1);
  assert.equal(page.strokes.length, 2);

  page.strokes = [{ unpacked: 'replaced' }];
  assert.equal(unpackCalls, 1);
  assert.deepEqual(page.strokes, [{ unpacked: 'replaced' }]);
});

test('setting strokes before first read skips unpacking completely', () => {
  let unpackCalls = 0;
  const page = {};
  attachLazyStrokes(page, [{ id: 'raw1' }], () => {
    unpackCalls++;
    return [{ unpacked: 'should-not-run' }];
  });

  page.strokes = [];
  assert.equal(unpackCalls, 0);
  assert.deepEqual(page.strokes, []);
  assert.equal(unpackCalls, 0);
});

test('alreadyUnpacked or empty rawStrokes assigns directly without calling unpackFn', () => {
  let unpackCalls = 0;
  const emptyPage = {};
  attachLazyStrokes(emptyPage, [], () => {
    unpackCalls++;
    return [];
  });
  assert.deepEqual(emptyPage.strokes, []);
  assert.equal(unpackCalls, 0);

  const pre = [{ points: [{ x: 5, y: 6 }] }];
  const prePage = {};
  attachLazyStrokes(prePage, pre, () => {
    unpackCalls++;
    return [];
  }, { alreadyUnpacked: true });
  assert.strictEqual(prePage.strokes, pre);
  assert.equal(unpackCalls, 0);
});

test('peekUnpackedStrokes and recompactLazyStrokes support lossless compaction and onReunpack without triggering lazy getter', () => {
  let unpackCalls = 0;
  let reunpackCalls = 0;
  const page = { pageId: 'p-compact' };

  attachLazyStrokes(
    page,
    [{ id: 's1' }, { id: 's2' }],
    (raw) => {
      unpackCalls++;
      return raw.map((item) => ({ ...item, unpacked: true }));
    },
    {
      onReunpack: (_target, strokes) => {
        reunpackCalls++;
        assert.equal(strokes.length, 2);
      }
    }
  );

  assert.equal(isPageStrokesUnpacked(page), false);
  assert.equal(peekUnpackedStrokes(page), null);
  assert.equal(unpackCalls, 0);

  const first = page.strokes;
  assert.equal(first.length, 2);
  assert.equal(unpackCalls, 1);
  assert.equal(reunpackCalls, 1);
  assert.equal(isPageStrokesUnpacked(page), true);
  assert.strictEqual(peekUnpackedStrokes(page), first);

  const compactedCount = recompactLazyStrokes(page, (strokes) => strokes.map((s) => ({ id: s.id })));
  assert.equal(compactedCount, 2);
  assert.equal(isPageStrokesUnpacked(page), false);
  assert.equal(peekUnpackedStrokes(page), null);

  const second = page.strokes;
  assert.equal(unpackCalls, 2);
  assert.equal(reunpackCalls, 2);
  assert.deepEqual(second, [{ id: 's1', unpacked: true }, { id: 's2', unpacked: true }]);

  // Explicit assignment replaces without calling onReunpack
  page.strokes = [{ id: 'replaced' }];
  assert.equal(reunpackCalls, 2);
  assert.equal(isPageStrokesUnpacked(page), true);
});
