import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldUseDelegatedInk,
  resolveDelegatedInkTrailStyle,
  syncDelegatedInkPresenter,
  updateDelegatedInkTrail,
  clearDelegatedInkPresenter,
  isDelegatedInkReady,
  getDelegatedInkStatus
} from './delegated-ink.js';

describe('render/delegated-ink: opt-in forced delegated ink presenter', () => {
  const prevNav = globalThis.navigator;

  afterEach(() => {
    clearDelegatedInkPresenter();
    if (prevNav === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNav,
        configurable: true
      });
    }
  });

  it('forces delegated ink when enabled for pen/marker even with filters active, and excludes pencil/highlighter/scribble/shapes', () => {
    assert.equal(shouldUseDelegatedInk({ enabled: false, tool: 'pen' }), false);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'pen' }), true);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'marker' }), true);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'pencil' }), false);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'highlighter' }), false);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'pen', scribbleMode: true }), false);
    assert.equal(shouldUseDelegatedInk({ enabled: true, tool: 'marker', hasPendingShape: true }), false);
  });

  it('computes contrast-safe trail color and viewport-scaled clamped diameter', () => {
    const light = resolveDelegatedInkTrailStyle({
      tool: 'marker',
      color: '#000000',
      strokeWidth: 4,
      isDarkMode: false,
      scale: 1.0
    });
    assert.equal(light.color, '#000000');
    assert.ok(light.diameter >= 1.2 && light.diameter <= 10);

    const dark = resolveDelegatedInkTrailStyle({
      tool: 'pen',
      color: '#000000',
      strokeWidth: 4,
      isDarkMode: true,
      scale: 2.0
    });
    assert.equal(dark.color, '#FFFFFF');
    assert.ok(dark.diameter > light.diameter);

    const constantZoom = resolveDelegatedInkTrailStyle({
      tool: 'marker',
      color: '#000000',
      strokeWidth: 4,
      widthScale: 0.25,
      isDarkMode: false,
      scale: 4.0
    });
    assert.equal(constantZoom.diameter, light.diameter);
  });

  it('acquires presenter cleanly, sends trail updates, and resets when disabled', async () => {
    const updates = [];
    const mockCanvas = { id: 'page-0' };
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        ink: {
          async requestPresenter({ presentationArea }) {
            assert.equal(presentationArea, mockCanvas);
            return {
              updateInkTrailStartPoint(ev, style) {
                updates.push({ ev, style });
              }
            };
          }
        }
      },
      configurable: true
    });

    const res = await syncDelegatedInkPresenter(mockCanvas, { enabled: true });
    assert.equal(res.status, 'ready');
    assert.equal(getDelegatedInkStatus(), 'ready');
    assert.equal(isDelegatedInkReady(mockCanvas), true);

    const fakeEvent = { pointerType: 'pen', clientX: 100, clientY: 120 };
    const ok = updateDelegatedInkTrail(fakeEvent, {
      enabled: true,
      tool: 'marker',
      color: '#2563eb',
      strokeWidth: 5,
      scale: 1.2,
      presentationArea: mockCanvas
    });
    assert.equal(ok, true);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].style.color, '#2563eb');

    await syncDelegatedInkPresenter(mockCanvas, { enabled: false });
    assert.equal(isDelegatedInkReady(), false);
    assert.equal(getDelegatedInkStatus(), 'idle');
  });
});
