import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveFullscreenState,
  reduceNativeFullscreenChange,
  isAppFullscreen,
  onAppFullscreenChange,
  setAppFullscreen
} from './fullscreen.js';

test('resolveFullscreenState returns true if native or fallback is active', () => {
  assert.equal(resolveFullscreenState({ nativeFullscreen: false, fallbackActive: false }), false);
  assert.equal(resolveFullscreenState({ nativeFullscreen: true, fallbackActive: false }), true);
  assert.equal(resolveFullscreenState({ nativeFullscreen: false, fallbackActive: true }), true);
  assert.equal(resolveFullscreenState({ nativeFullscreen: true, fallbackActive: true }), true);
});

test('reduceNativeFullscreenChange enters native fullscreen cleanly', () => {
  const next = reduceNativeFullscreenChange({
    wasNativeActive: false,
    isNativeNow: true,
    fallbackActive: true
  });
  assert.deepEqual(next, {
    nativeActive: true,
    fallbackActive: false,
    isFullscreen: true
  });
});

test('reduceNativeFullscreenChange exits both native and fallback when user presses Esc from native fullscreen', () => {
  const next = reduceNativeFullscreenChange({
    wasNativeActive: true,
    isNativeNow: false,
    fallbackActive: false
  });
  assert.deepEqual(next, {
    nativeActive: false,
    fallbackActive: false,
    isFullscreen: false
  });
});

test('reduceNativeFullscreenChange keeps CSS fallback active when browser blocks native fullscreen', () => {
  const next = reduceNativeFullscreenChange({
    wasNativeActive: false,
    isNativeNow: false,
    fallbackActive: true
  });
  assert.deepEqual(next, {
    nativeActive: false,
    fallbackActive: true,
    isFullscreen: true
  });
});

test('setAppFullscreen(false) waits for native exitFullscreen promise before notifying listeners', async () => {
  const prevDocument = globalThis.document;
  let resolveExit;
  const mockDoc = {
    fullscreenElement: { tagName: 'HTML' },
    documentElement: {},
    body: {
      classes: new Set(),
      classList: {
        toggle(cls, force) {
          if (force) mockDoc.body.classes.add(cls);
          else mockDoc.body.classes.delete(cls);
        }
      }
    },
    getElementById() { return null; },
    exitFullscreen() {
      return new Promise((res) => {
        resolveExit = () => {
          mockDoc.fullscreenElement = null;
          res();
        };
      });
    }
  };
  globalThis.document = mockDoc;

  const events = [];
  const off = onAppFullscreenChange((val) => events.push(val));
  try {
    const syncResult = setAppFullscreen(false);
    assert.equal(syncResult, true, 'native fullscreenElement is still active synchronously');
    assert.deepEqual(events, [], 'must NOT emit premature true notification before exitFullscreen resolves');

    resolveExit();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(isAppFullscreen(), false);
    assert.deepEqual(events, [false], 'should notify false once native exitFullscreen completes');
  } finally {
    off();
    globalThis.document = prevDocument;
  }
});
