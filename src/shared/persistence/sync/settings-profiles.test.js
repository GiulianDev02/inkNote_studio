import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../core/app-settings.js';
import { profileKey, setProfileOwner } from '../../core/profile-scope.js';
import {
  createEmptyUserSymbolProfile, loadUserSymbolProfile, saveUserSymbolProfile,
  upsertUserSymbolSample, clearUserSymbolProfile
} from '../../../notebook/tools/shapes/user-symbol-profile.js';
import {
  deviceName, makeDeviceId, validDeviceId, planRestore, readProfileValues, snapshotSettings
} from './settings-profiles.js';

const local = normalizeSettings(DEFAULT_SETTINGS);
const configured = {
  ...local, showDeveloperOptions: true, deferGraphicsDuringInk: true,
  pressureSensitivity: 83, useRawPointerUpdate: true, theme: 'dark',
  inkPipeline: { ...local.inkPipeline, enableDiagonalWobbleFilter: true, inkFillMode: 'hybrid',
    useLegacyLiveFilters: true, disableVisualFilters: true, samples: [123] }
};

test('sync includes developer preferences but never samples, runtime flags or diagnostics', () => {
  const values = snapshotSettings({
    ...configured, recording: true, hud: true, diagnostic: {}, symbols: { beta: [] },
    pagesSidebar: { position: 'right', secret: true }, libraryOnlyFavorites: true
  }, { outputMode: 'vector', fontFamily: 'mono', samples: [2] });
  assert.doesNotMatch(JSON.stringify(values), /samples|symbols|secret|recording|hud|diagnostic|disableVisualFilters|libraryOnlyFavorites/);
  assert.deepEqual(values.general.renderPrefs, { outputMode: 'vector', fontFamily: 'mono' });
  assert.equal(values.device.showDeveloperOptions, true);
  assert.equal(values.device.deferGraphicsDuringInk, true);
  assert.equal(values.device.inkPipeline.useLegacyLiveFilters, true);
  assert.equal(values.general.pressureSensitivity, undefined);
  for (const [kind, data] of Object.entries(values)) assert.deepEqual(readProfileValues(kind, data), data);
});

test('general and device profiles are independently restorable', () => {
  const { general, device } = snapshotSettings(configured);
  const a = planRestore(local, { general }, {});
  assert.equal(a.patch.theme, 'dark');
  assert.equal(a.patch.inkPipeline, undefined);
  assert.equal(a.patch.pressureSensitivity, undefined);
  const b = planRestore(local, { device }, { raw: true, diagonal: true, worker: true });
  assert.equal(b.patch.theme, undefined);
  assert.equal(b.renderPrefs, null);
  const restored = normalizeSettings({ ...local, ...b.patch });
  assert.equal(restored.pressureSensitivity, 83);
  assert.equal(restored.inkPipeline.disableVisualFilters, false);
  assert.equal(restored.inkPipeline.enableDiagonalWobbleFilter, true);
  assert.equal(restored.inkPipeline.useQuadCircleFill, false);
  assert.equal(restored.useRawPointerUpdate, true);
});

test('foreign device import preserves unsupported local controls without editing the source', () => {
  const source = snapshotSettings(configured);
  const original = JSON.stringify(source);
  const result = planRestore(local, source, { landing: true, fast: true });
  assert.ok(result.skipped.includes('enableDiagonalWobbleFilter'));
  assert.ok(result.skipped.includes('useRawPointerUpdate'));
  assert.equal(result.patch.inkPipeline.enableDiagonalWobbleFilter, false);
  assert.equal(result.patch.deferGraphicsDuringInk, undefined);
  assert.equal(result.patch.pressureSensitivity, 83);
  assert.equal(JSON.stringify(source), original);
});

test('rejects unknown, incomplete or unnormalized cloud data', () => {
  const { general, device } = snapshotSettings(configured);
  for (const invalid of [{}, null, { ...device, showDeveloperOptions: 1 }, { ...device, pressureHeavy: 9999 },
    { ...device, inkPipeline: { ...device.inkPipeline, disableVisualFilters: true } }]) {
    assert.throws(() => readProfileValues('device', invalid));
  }
  assert.throws(() => readProfileValues('general', { ...general, renderPrefs: { ...general.renderPrefs, symbols: {} } }));
  assert.throws(() => readProfileValues('general', { ...general, theme: 'invalid' }));
});

test('device identities are independent from editable labels', () => {
  const id = makeDeviceId();
  assert.ok(validDeviceId(id));
  assert.notEqual(makeDeviceId(), id);
  assert.ok(!validDeviceId('general'));
  assert.ok(!validDeviceId('device_../other'));
  assert.equal(deviceName('  iPad   Air  '), 'iPad Air');
  for (const bad of ['', ' ', 'a'.repeat(49), 'A\u202eB']) assert.throws(() => deviceName(bad));
});

test('guest and two signed-in users cannot load or clear each other’s samples via the profile store', () => {
  const data = new Map();
  const old = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)
  };
  const save = id => saveUserSymbolProfile(upsertUserSymbolSample(createEmptyUserSymbolProfile(), id,
    [[{ x: 0, y: 1 }, { x: 30, y: 12 }]]));
  const ids = () => Object.keys(loadUserSymbolProfile().symbols);
  try {
    save('alpha');
    const keys = new Set([profileKey('inknote_settings')]);
    setProfileOwner('A');
    keys.add(profileKey('inknote_settings'));
    assert.deepEqual(ids(), []);
    save('beta');
    setProfileOwner('B');
    keys.add(profileKey('inknote_settings'));
    assert.equal(keys.size, 3);
    assert.deepEqual(ids(), []);
    save('gamma');
    clearUserSymbolProfile();
    setProfileOwner('A');
    assert.deepEqual(ids(), ['beta']);
    setProfileOwner(null);
    assert.deepEqual(ids(), ['alpha']);
  } finally {
    setProfileOwner(null);
    globalThis.localStorage = old;
  }
});

test('Firestore preference field lists track the three client allowlists', () => {
  const rules = readFileSync(new URL('../../../../firestore.rules', import.meta.url), 'utf8');
  const { general, device } = snapshotSettings(local);
  for (const [name, value] of [['General', general], ['Device', device], ['Pipeline', device.inkPipeline]]) {
    const body = rules.split('function valid' + name + 'Preferences(v) {')[1];
    const fields = body.split('v.keys().hasOnly([')[1].split('])')[0].match(/[a-zA-Z]+/g);
    assert.deepEqual(fields.sort(), Object.keys(value).sort());
  }
});

test('legacy menu profiles acquire CAD before Page without changing the saved order', () => {
  const { general } = snapshotSettings(local);
  const old = {
    ...general, mainMenuOrder: ['selection', 'page', 'writing', 'shapes', 'text'],
    mainMenuHidden: ['writing', 'text']
  };
  const migrated = readProfileValues('general', old);
  assert.deepEqual(migrated.mainMenuOrder, ['selection', 'cad', 'page', 'writing', 'shapes', 'text']);
  assert.deepEqual(migrated.mainMenuHidden, old.mainMenuHidden);
  assert.equal(old.mainMenuOrder.length, 5);
  assert.deepEqual(readProfileValues('general', migrated), migrated);
  const hidden = { ...migrated, mainMenuHidden: ['cad', 'text', 'writing'] };
  assert.deepEqual(planRestore(local, { general: hidden }, {}).patch.mainMenuHidden, hidden.mainMenuHidden);
  for (const patch of [
    { mainMenuOrder: ['cad', 'page', 'writing', 'shapes', 'text'] },
    { mainMenuOrder: ['text', 'page', 'writing', 'shapes', 'text'] },
    { mainMenuOrder: ['text'] }, { mainMenuHidden: ['cad'] },
    { mainMenuHidden: ['writing', 'text', 'selection'] }, { symbols: {} }
  ]) assert.throws(() => readProfileValues('general', { ...old, ...patch }));
});

test('Firestore menu lists accept all current tabs and require all five original tabs', () => {
  const rules = readFileSync(new URL('../../../../firestore.rules', import.meta.url), 'utf8');
  const menu = snapshotSettings(local).general.mainMenuOrder;
  for (const [method, expected] of [['hasOnly', menu], ['hasAll', menu.filter(id => id !== 'cad')]]) {
    const allowed = rules.split('v.mainMenuOrder.' + method + '([')[1].split('])')[0].match(/[a-zA-Z]+/g);
    assert.deepEqual(allowed, expected);
  }
  assert.match(rules, /v\.mainMenuHidden\.hasOnly\(v\.mainMenuOrder\)/);
  assert.match(rules, /v\.mainMenuHidden\.size\(\) <= v\.mainMenuOrder\.size\(\) - 3/);
});
