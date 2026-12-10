import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

function createStubEnvironment() {
  if (typeof globalThis.HTMLElement === 'undefined') {
    globalThis.HTMLElement = class HTMLElement {};
  }
  const docListeners = new Map();
  const winListeners = new Map();
  globalThis.window = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    visualViewport: null
  };
  globalThis.document = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of (docListeners.get(type) || [])) {
        fn(event);
      }
    }
  };
  return globalThis.document;
}

const doc = createStubEnvironment();
const {
  registerExternalMenuCloser,
  closeAllFloatingMenus
} = await import('./floating-menu.js');

describe('ui-components/floating-menu: centralized external popover closing', () => {
  it('closes open external popovers on outside pointerdown while ignoring inside/trigger targets', () => {
    const insideTarget = { tag: 'inside' };
    const triggerTarget = { tag: 'trigger' };
    const outsideTarget = { tag: 'outside' };

    let popoverOpen = true;
    let closeCount = 0;

    registerExternalMenuCloser(
      'testPopoverA',
      () => {
        closeCount += 1;
        popoverOpen = false;
      },
      {
        isOpen: () => popoverOpen,
        containsTarget: (t) => t === insideTarget || t === triggerTarget
      }
    );

    doc.dispatch('pointerdown', { target: insideTarget });
    assert.equal(closeCount, 0);
    assert.equal(popoverOpen, true);

    doc.dispatch('pointerdown', { target: triggerTarget });
    assert.equal(closeCount, 0);
    assert.equal(popoverOpen, true);

    doc.dispatch('pointerdown', { target: outsideTarget });
    assert.equal(closeCount, 1);
    assert.equal(popoverOpen, false);

    // Does not close again when already closed
    doc.dispatch('pointerdown', { target: outsideTarget });
    assert.equal(closeCount, 1);
  });

  it('closeAllFloatingMenus respects exceptId for external closers', () => {
    let closedA = 0;
    let closedB = 0;

    registerExternalMenuCloser('testPopoverA', () => { closedA += 1; });
    registerExternalMenuCloser('testPopoverB', () => { closedB += 1; });

    closeAllFloatingMenus({ exceptId: 'testPopoverB' });
    assert.equal(closedA, 1);
    assert.equal(closedB, 0);
  });
});
