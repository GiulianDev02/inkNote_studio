import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setProfileOwner } from './profile-scope.js';
import { state } from './state.js';
import {
  DEFAULT_SETTINGS,
  setMouseSketch,
  getSettings,
  updateSettings,
  resetSettings,
  reloadAccountSettings,
  onSettingsChanged
} from './app-settings.js';

describe('app-settings: updateSettings & resetSettings', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  let storageData;

  beforeEach(() => {
    storageData = new Map();
    const classSet = new Set();
    const dataset = {};
    globalThis.localStorage = {
      getItem: (k) => (storageData.has(k) ? storageData.get(k) : null),
      setItem: (k, v) => storageData.set(k, String(v)),
      removeItem: (k) => storageData.delete(k)
    };
    globalThis.window = {
      matchMedia: () => ({ matches: false, addEventListener() {} })
    };
    globalThis.document = {
      body: {
        classList: {
          toggle(name, force) {
            if (force === undefined) {
              if (classSet.has(name)) classSet.delete(name);
              else classSet.add(name);
            } else if (force) {
              classSet.add(name);
            } else {
              classSet.delete(name);
            }
          },
          contains: (name) => classSet.has(name)
        },
        dataset
      }
    };
  });

  afterEach(() => {
    resetSettings({ persist: false });
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
  });

  it('Schizzo usa il mouse solo su desktop senza touch e conserva la preferenza del profilo', () => {
    const platform = state.platform;
    try {
      updateSettings({ palmRejection: true });
      for (const [isDesktop, hasTouch, allowMouse] of [[true, false, true], [true, true, false], [false, true, false]]) {
        state.platform = { isDesktop, hasTouch };
        setMouseSketch(true);
        assert.equal(state.fingerWriting, allowMouse);
        assert.equal(getSettings().palmRejection, true);
        setMouseSketch(false);
        assert.equal(state.palmRejection, true);
      }
    } finally {
      state.platform = platform;
      setMouseSketch(false);
    }
  });

  it('loads independent settings on login, account switch and logout', () => {
    try {
      updateSettings({ pressureSensitivity: 38 });
      setProfileOwner('A');
      reloadAccountSettings();
      assert.equal(getSettings().pressureSensitivity, 50);
      updateSettings({ pressureSensitivity: 72, showDeveloperOptions: true });
      setProfileOwner('B');
      reloadAccountSettings();
      assert.equal(getSettings().showDeveloperOptions, false);
      updateSettings({ pressureSensitivity: 92 });
      setProfileOwner('A');
      reloadAccountSettings();
      assert.equal(getSettings().pressureSensitivity, 72);
      assert.equal(getSettings().showDeveloperOptions, true);
    } finally {
      setProfileOwner(null);
      reloadAccountSettings();
    }
    assert.equal(getSettings().pressureSensitivity, 38);
    assert.equal(getSettings().showDeveloperOptions, false);
  });

  it('keeps the app-level theme immediately consistent across login, account switch and logout', () => {
    try {
      // One-time migration: account A already had theme='dark' saved before inknote_theme existed
      storageData.set('inknote_settings:account:A', JSON.stringify({ theme: 'dark', pressureSensitivity: 64 }));
      storageData.set('inknote_settings:account:B', JSON.stringify({ theme: 'light', pressureSensitivity: 40 }));
      setProfileOwner('A');
      reloadAccountSettings();
      assert.equal(storageData.get('inknote_theme'), 'dark');
      assert.equal(getSettings().theme, 'dark');
      assert.equal(state.isDarkMode, true);

      // Switching to account B (which still has old theme='light') must NOT flip the app theme
      setProfileOwner('B');
      reloadAccountSettings();
      assert.equal(getSettings().pressureSensitivity, 40);
      assert.equal(getSettings().theme, 'dark');
      assert.equal(state.isDarkMode, true);

      // Logging out to guest must keep the last used app theme
      setProfileOwner(null);
      reloadAccountSettings();
      assert.equal(getSettings().theme, 'dark');
      assert.equal(state.isDarkMode, true);

      // Explicit theme change updates both app-level key and current profile
      updateSettings({ theme: 'light' });
      assert.equal(storageData.get('inknote_theme'), 'light');
      assert.equal(JSON.parse(storageData.get('inknote_settings')).theme, 'light');
      assert.equal(state.isDarkMode, false);

      // Failed global write with requireStorage rolls back profile write
      const before = getSettings();
      const origSetItem = localStorage.setItem;
      localStorage.setItem = (k, v) => {
        if (k === 'inknote_theme') throw new Error('quota');
        origSetItem(k, v);
      };
      try {
        assert.throws(() => updateSettings({ theme: 'dark' }, { requireStorage: true }), /quota/);
        assert.equal(getSettings(), before);
        assert.equal(JSON.parse(storageData.get('inknote_settings')).theme, 'light');
      } finally {
        localStorage.setItem = origSetItem;
      }
    } finally {
      setProfileOwner(null);
      reloadAccountSettings();
    }
  });

  it('does not apply a restore when its local write fails', () => {
    const before = getSettings();
    const orig = localStorage.setItem;
    localStorage.setItem = () => { throw new Error('quota'); };
    try {
      assert.throws(() => updateSettings({ pressureSensitivity: 84 }, { requireStorage: true }), /quota/);
      assert.equal(getSettings(), before);
    } finally {
      localStorage.setItem = orig;
    }
  });

  it('keeps graphics deferral opt-in, independent from input and limited to developer mode', () => {
    resetSettings({ persist: false });
    assert.equal(getSettings().deferGraphicsDuringInk, false);
    updateSettings({ deferGraphicsDuringInk: true });
    assert.equal(getSettings().deferGraphicsDuringInk, false);
    updateSettings({ showDeveloperOptions: true, deferGraphicsDuringInk: true });
    assert.equal(getSettings().deferGraphicsDuringInk, true);
    assert.equal(getSettings().useRawPointerUpdate, DEFAULT_SETTINGS.useRawPointerUpdate);
    assert.equal(getSettings().useDesynchronizedLiveCanvas, DEFAULT_SETTINGS.useDesynchronizedLiveCanvas);
    updateSettings({ showDeveloperOptions: false });
    assert.equal(getSettings().deferGraphicsDuringInk, false);
  });

  it('stops inspection and legacy tests without losing the saved input and rendering preferences', () => {
    resetSettings({ persist: false });
    updateSettings({
      showDeveloperOptions: true, useRawPointerUpdate: true, useDesynchronizedLiveCanvas: false,
      inkPipeline: { ...getSettings().inkPipeline, disableVisualFilters: true, useLegacyLiveFilters: true, enableDedup: false }
    });
    assert.equal(getSettings().inkPipeline.disableVisualFilters, true);
    assert.equal(getSettings().inkPipeline.useLegacyLiveFilters, true);
    updateSettings({ showDeveloperOptions: false });
    const settings = getSettings();
    assert.equal(settings.inkPipeline.disableVisualFilters, false);
    assert.equal(settings.inkPipeline.useLegacyLiveFilters, false);
    assert.equal(settings.inkPipeline.enableDedup, false);
    assert.equal(settings.useRawPointerUpdate, true);
    assert.equal(settings.useDesynchronizedLiveCanvas, false);
    updateSettings({ showDeveloperOptions: true });
    assert.equal(getSettings().inkPipeline.disableVisualFilters, false);
    assert.equal(getSettings().inkPipeline.useLegacyLiveFilters, false);
  });

  it('resetSettings restores all defaults and supports persist: false preview mode', () => {
    updateSettings({
      theme: 'dark',
      dockSize: 'large',
      handedness: 'left',
      pressureSensitivity: 85,
      palmRejection: false,
      pagesSidebar: { open: true, position: 'right' }
    }, { persist: true });

    const beforeResetSaved = JSON.parse(storageData.get('inknote_settings'));
    assert.equal(beforeResetSaved.theme, 'dark');
    assert.equal(getSettings().handedness, 'left');
    assert.equal(state.fingerWriting, true);

    const previewed = resetSettings({ persist: false });
    assert.equal(previewed.theme, DEFAULT_SETTINGS.theme);
    assert.equal(previewed.dockSize, DEFAULT_SETTINGS.dockSize);
    assert.equal(previewed.handedness, DEFAULT_SETTINGS.handedness);
    assert.equal(previewed.pressureSensitivity, DEFAULT_SETTINGS.pressureSensitivity);
    assert.equal(previewed.palmRejection, DEFAULT_SETTINGS.palmRejection);
    assert.deepEqual(previewed.pagesSidebar, DEFAULT_SETTINGS.pagesSidebar);
    assert.equal(state.fingerWriting, false);
    // persist: false leaves localStorage untouched until confirmed
    assert.equal(JSON.parse(storageData.get('inknote_settings')).theme, 'dark');

    resetSettings();
    const persistedAfterReset = JSON.parse(storageData.get('inknote_settings'));
    assert.equal(persistedAfterReset.theme, DEFAULT_SETTINGS.theme);
    assert.equal(persistedAfterReset.dockSize, DEFAULT_SETTINGS.dockSize);
    assert.equal(persistedAfterReset.pressureSensitivity, DEFAULT_SETTINGS.pressureSensitivity);
  });

  it('persists adaptivePressure, showPenCursor, delegatedInk, baseJitterStrength, diagonalWobbleStrength, legacySmoothingStrength and migrates legacy inkPipeline flags', () => {
    const updated = updateSettings({
      adaptivePressure: false,
      showPenCursor: false,
      delegatedInk: true,
      useRawPointerUpdate: true,
      useDesynchronizedLiveCanvas: false,
      showDeveloperOptions: true,
      palmRejectionLevel: 'pen-only',
      screenConstantWidth: true,
      curveInterpolation: 'cardinal',
      curveTension: 0.25,
      baseJitterStrength: 82,
      diagonalWobbleStrength: 78,
      legacySmoothingStrength: 45,
      widthSmoothingStrength: 70,
      invertDoubleTapZoom: true,
      inkPipeline: {
        enableDedup: false,
        decoupleZoom: false,
        enableHoverPrediction: false,
        enableZoomOutPostSmoothing: false,
        enablePostSmoothing: false,
        enablePostCompaction: false
      }
    }, { persist: true });

    assert.equal(updated.adaptivePressure, false);
    assert.equal(updated.showPenCursor, false);
    assert.equal(updated.delegatedInk, true);
    assert.equal(updated.useRawPointerUpdate, true);
    assert.equal(updated.useDesynchronizedLiveCanvas, false);
    assert.equal(updated.showDeveloperOptions, true);
    assert.equal('palmRejectionLevel' in updated, false);
    assert.equal('palmRejectionLevel' in state, false);
    assert.equal(updated.screenConstantWidth, true);
    assert.equal(updated.curveInterpolation, 'cardinal');
    assert.equal(updated.curveTension, 0.25);
    assert.equal(updated.baseJitterStrength, 82);
    assert.equal(updated.diagonalWobbleStrength, 78);
    assert.equal(updated.legacySmoothingStrength, 45);
    assert.equal(updated.widthSmoothingStrength, 70);
    assert.equal(updated.invertDoubleTapZoom, true);
    assert.equal(updated.inkPipeline.enableDedup, false);
    assert.equal(updated.inkPipeline.decoupleZoom, false);
    assert.equal(updated.inkPipeline.enableHoverPrediction, false);
    assert.equal(updated.inkPipeline.enableZoomOutPostSmoothing, false);
    assert.equal(updated.inkPipeline.enablePostSmoothing, false);
    assert.equal(updated.inkPipeline.enablePostCompaction, false);
    assert.equal('enableLiveSpatialFilter' in updated.inkPipeline, false);
    assert.equal('enablePressureSmoothing' in updated.inkPipeline, false);
    assert.equal('enableSplineCurves' in updated.inkPipeline, false);

    // Migrazione retrocompatibile: vecchio enableSplineCurves=false senza curveInterpolation -> linear
    const migrated = updateSettings({
      curveInterpolation: undefined,
      inkPipeline: {
        enableSplineCurves: false,
        enableLiveSpatialFilter: false,
        enablePressureSmoothing: false
      }
    }, { persist: false });
    assert.equal(migrated.curveInterpolation, 'linear');
    assert.equal('enableSplineCurves' in migrated.inkPipeline, false);
    assert.equal('enableLiveSpatialFilter' in migrated.inkPipeline, false);
    assert.equal('enablePressureSmoothing' in migrated.inkPipeline, false);

    const invalidFallback = updateSettings({
      palmRejectionLevel: 'invalid-mode',
      curveInterpolation: 'bogus',
      curveTension: 5,
      baseJitterStrength: 200,
      diagonalWobbleStrength: 150,
      legacySmoothingStrength: -12,
      widthSmoothingStrength: 180
    }, { persist: false });
    assert.equal('palmRejectionLevel' in invalidFallback, false);
    assert.equal(invalidFallback.curveInterpolation, 'catmull-rom');
    assert.equal(invalidFallback.curveTension, 1);
    assert.equal(invalidFallback.baseJitterStrength, 100);
    assert.equal(invalidFallback.diagonalWobbleStrength, 100);
    assert.equal(invalidFallback.legacySmoothingStrength, 0);
    assert.equal(invalidFallback.widthSmoothingStrength, 100);

    const restored = resetSettings({ persist: true });
    assert.equal(restored.adaptivePressure, DEFAULT_SETTINGS.adaptivePressure);
    assert.equal(restored.showPenCursor, true);
    assert.equal(restored.delegatedInk, false);
    assert.equal(restored.useRawPointerUpdate, false);
    assert.equal(restored.useDesynchronizedLiveCanvas, true);
    assert.equal(restored.showDeveloperOptions, false);
    assert.equal(restored.screenConstantWidth, false);
    assert.equal(restored.curveInterpolation, 'catmull-rom');
    assert.equal(restored.curveTension, 0.5);
    assert.equal(restored.baseJitterStrength, DEFAULT_SETTINGS.baseJitterStrength);
    assert.equal(restored.diagonalWobbleStrength, 65);
    assert.equal(restored.legacySmoothingStrength, 35);
    assert.equal(restored.widthSmoothingStrength, 35);
    assert.equal(DEFAULT_SETTINGS.invertDoubleTapZoom, false);
    assert.equal(restored.invertDoubleTapZoom, false);
    assert.deepEqual(restored.inkPipeline, DEFAULT_SETTINGS.inkPipeline);
  });

  it('skips settings:changed and localStorage writes when values are unchanged, and persists unpersisted previews', () => {
    const events = [];
    let active = true;
    onSettingsChanged((payload) => {
      if (active) events.push(payload);
    });
    const origSetItem = globalThis.localStorage.setItem;
    let writeCount = 0;
    globalThis.localStorage.setItem = (k, v) => {
      writeCount++;
      origSetItem(k, v);
    };

    try {
      const snap = getSettings();
      storageData.set('inknote_theme', snap.theme);
      const snapshotClone = {
        ...snap,
        pagesSidebar: { ...snap.pagesSidebar },
        inkPipeline: { ...snap.inkPipeline }
      };

      // Closing/cancelling with zero edits must emit zero events and write zero times
      updateSettings(snapshotClone, { persist: true });
      assert.equal(events.length, 0);
      assert.equal(writeCount, 0);

      // Changing only one key in a full object payload reports only that changed key
      updateSettings({
        ...snapshotClone,
        dockSize: 'large'
      }, { persist: false });
      assert.equal(events.length, 1);
      assert.deepEqual(events[0].changed, ['dockSize']);
      assert.equal(writeCount, 0);

      // Confirming the already-applied preview must still write to localStorage without emitting again
      updateSettings({
        ...getSettings(),
        pagesSidebar: { ...getSettings().pagesSidebar },
        inkPipeline: { ...getSettings().inkPipeline }
      }, { persist: true });
      assert.equal(events.length, 1);
      assert.equal(writeCount, 1);
      assert.equal(JSON.parse(storageData.get('inknote_settings')).dockSize, 'large');
    } finally {
      active = false;
      globalThis.localStorage.setItem = origSetItem;
    }
  });
});
