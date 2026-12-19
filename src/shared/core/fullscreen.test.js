import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveFullscreenState,
  reduceNativeFullscreenChange,
  reduceDesktopFullscreenSync,
  isAppFullscreen,
  initAppFullscreenSync,
  onAppFullscreenChange,
  setAppFullscreen,
  toggleAppFullscreen,
  _resetFullscreenStateForTests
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

test('reduceDesktopFullscreenSync guards against stale mid-animation macOS events and reconciles afterwards', () => {
  assert.deepEqual(
    reduceDesktopFullscreenSync({
      incomingActive: false,
      pendingTarget: true,
      pendingUntilMs: 2000,
      nowMs: 1200
    }),
    { apply: false, active: true, clearPending: false }
  );

  assert.deepEqual(
    reduceDesktopFullscreenSync({
      incomingActive: true,
      pendingTarget: true,
      pendingUntilMs: 2000,
      nowMs: 1500
    }),
    { apply: true, active: true, clearPending: true }
  );

  assert.deepEqual(
    reduceDesktopFullscreenSync({
      incomingActive: false,
      pendingTarget: true,
      pendingUntilMs: 2000,
      nowMs: 2100
    }),
    { apply: true, active: false, clearPending: true }
  );
});

test('setAppFullscreen(false) waits for native exitFullscreen promise before notifying listeners', async () => {
  _resetFullscreenStateForTests();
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
    _resetFullscreenStateForTests();
    globalThis.document = prevDocument;
  }
});

test('Tauri desktop syncs macOS green-button fullscreen and toggles native window without nested HTML requestFullscreen', async () => {
  _resetFullscreenStateForTests();
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;

  let htmlRequestCalls = 0;
  let htmlExitCalls = 0;
  const invokeCalls = [];
  let osFullscreen = false;

  const btnAttrs = new Map();
  const iconExpand = { style: { display: '' } };
  const iconReduce = { style: { display: 'none' } };
  const libBtn = {
    title: 'Schermo intero',
    setAttribute(k, v) { btnAttrs.set(k, v); }
  };

  const mockDoc = {
    fullscreenElement: null,
    documentElement: {
      requestFullscreen() {
        htmlRequestCalls++;
        return Promise.resolve();
      }
    },
    body: {
      classes: new Set(),
      classList: {
        toggle(cls, force) {
          if (force) mockDoc.body.classes.add(cls);
          else mockDoc.body.classes.delete(cls);
        }
      }
    },
    addEventListener() {},
    exitFullscreen() {
      htmlExitCalls++;
      mockDoc.fullscreenElement = null;
      return Promise.resolve();
    },
    getElementById(id) {
      if (id === 'libraryFullscreenBtn') return libBtn;
      if (id === 'libFullscreenIconExpand') return iconExpand;
      if (id === 'libFullscreenIconReduce') return iconReduce;
      return null;
    }
  };

  const winListeners = new Map();
  const mockWin = {
    __TAURI_INTERNALS__: {
      invoke(cmd, args) {
        invokeCalls.push({ cmd, args });
        if (cmd === 'desktop_get_window_fullscreen') {
          return Promise.resolve(osFullscreen);
        }
        if (cmd === 'desktop_set_window_fullscreen') {
          osFullscreen = Boolean(args?.fullscreen);
          return Promise.resolve(osFullscreen);
        }
        return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
      }
    },
    addEventListener(type, fn) {
      winListeners.set(type, fn);
    }
  };

  globalThis.document = mockDoc;
  globalThis.window = mockWin;

  const events = [];
  const off = onAppFullscreenChange((val) => events.push(val));

  try {
    initAppFullscreenSync();
    await Promise.resolve();
    assert.equal(isAppFullscreen(), false);
    assert.equal(typeof mockWin.__INKNOTE_ON_NATIVE_FULLSCREEN__, 'function');

    // Simulate user clicking the green traffic-light button on macOS
    osFullscreen = true;
    mockWin.__INKNOTE_ON_NATIVE_FULLSCREEN__(true);
    assert.equal(isAppFullscreen(), true);
    assert.equal(libBtn.title, 'Esci da schermo intero');
    assert.equal(btnAttrs.get('aria-pressed'), 'true');
    assert.equal(iconExpand.style.display, 'none');
    assert.equal(iconReduce.style.display, '');
    assert.deepEqual(events, [true]);

    // Clicking the app fullscreen button MUST exit native window fullscreen, NOT enter HTML fullscreen
    const afterToggle = toggleAppFullscreen();
    await Promise.resolve();
    assert.equal(afterToggle, false);
    assert.equal(isAppFullscreen(), false);
    assert.equal(htmlRequestCalls, 0, 'must NEVER call HTML requestFullscreen in Tauri desktop');
    assert.equal(osFullscreen, false);
    assert.equal(libBtn.title, 'Schermo intero');
    assert.equal(iconExpand.style.display, '');
    assert.equal(iconReduce.style.display, 'none');
    assert.deepEqual(
      invokeCalls.filter((c) => c.cmd === 'desktop_set_window_fullscreen'),
      [{ cmd: 'desktop_set_window_fullscreen', args: { fullscreen: false } }]
    );

    // Entering fullscreen from the app button also uses Tauri native window fullscreen only
    const reEntered = setAppFullscreen(true);
    await Promise.resolve();
    assert.equal(reEntered, true);
    assert.equal(htmlRequestCalls, 0);
    assert.equal(osFullscreen, true);

    // If stale HTML fullscreen were somehow active, exiting from Tauri clears it too
    mockDoc.fullscreenElement = { tagName: 'HTML' };
    setAppFullscreen(false);
    await Promise.resolve();
    assert.equal(htmlExitCalls, 1);
    assert.equal(osFullscreen, false);
  } finally {
    off();
    _resetFullscreenStateForTests();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});
