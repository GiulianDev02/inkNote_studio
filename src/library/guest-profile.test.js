import test from 'node:test';
import assert from 'node:assert/strict';
import { profileKey, setProfileOwner } from '../shared/core/profile-scope.js';
import { SETTINGS_STORAGE_KEY as settings } from '../shared/core/app-settings.js';
import {
  USER_SYMBOL_PROFILE_STORAGE_KEY as symbols, createEmptyUserSymbolProfile,
  upsertUserSymbolSample, setUserSymbolRenderPrefs
} from '../notebook/tools/shapes/user-symbol-profile.js';
import { inspectGuestProfile, guestClaimSummary } from './guest-profile.js';

function setup(t) {
  setProfileOwner('A');
  t.after(() => setProfileOwner(null));
  const map = new Map();
  const storage = {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key)
  };
  const save = (k, obj) => storage.setItem(k, JSON.stringify(obj));
  const read = k => JSON.parse(storage.getItem(k));
  const sample = (id, x = 5, previous = createEmptyUserSymbolProfile()) =>
    upsertUserSymbolSample(previous, id, [[{ x: 0, y: 1 }, { x, y: 12 }]]);
  save(symbols, setUserSymbolRenderPrefs(sample('alpha'), { fontFamily: 'hand' }));
  save(settings, { pressureSensitivity: 74, theme: 'light', showDeveloperOptions: true,
    inkPipeline: { disableVisualFilters: true } });
  storage.setItem('inknote_theme', 'dark');
  const inspect = () => inspectGuestProfile('A', storage);
  return { map, storage, read, save, sample, inspect, target: profileKey(settings), dest: profileKey(symbols) };
}

test('preferences move separately from private handwriting without enabling inspection', t => {
  const { read, save, sample, inspect, target, dest } = setup(t);
  save(dest, sample('beta'));
  const other = read(dest).symbols;
  inspect().move({ preferences: true });
  assert.equal(read(settings), null);
  assert.equal(read(target).theme, 'dark');
  assert.equal(read(target).pressureSensitivity, 74);
  assert.equal(read(target).inkPipeline.disableVisualFilters, false);
  assert.deepEqual(read(dest).symbols, other);
  assert.equal(read(dest).renderPrefs.fontFamily, 'hand');
  assert.deepEqual(Object.keys(read(symbols).symbols), ['alpha']);
  assert.equal(inspect().settings, false);
  inspect().move({ handwriting: true });
  assert.deepEqual(Object.keys(read(dest).symbols).sort(), ['alpha', 'beta']);
  assert.equal(read(symbols), null);
});

test('moving only samples leaves guest font and all app settings untouched', t => {
  const { read, inspect, target, dest } = setup(t);
  const original = read(settings);
  inspect().move({ handwriting: true });
  assert.deepEqual(read(settings), original);
  assert.equal(read(target), null);
  assert.equal(read(symbols).renderPrefs.fontFamily, 'hand');
  assert.deepEqual(read(symbols).symbols, {});
  assert.notEqual(read(dest).renderPrefs.fontFamily, 'hand');
  assert.equal(inspect().symbolCount, 0);
});

test('replacing settings or overlapping symbols requires explicit confirmation', t => {
  const { map, read, save, sample, inspect, target, dest } = setup(t);
  save(target, { pressureSensitivity: 31 });
  save(dest, sample('alpha', 10, sample('beta')));
  const prev = new Map(map);
  const before = read(dest);
  const profile = inspect();
  assert.equal(profile.overlaps, 1);
  assert.equal(profile.settingsConflict, true);
  assert.throws(() => profile.move({ preferences: true }));
  assert.throws(() => profile.move({ handwriting: true }));
  assert.deepEqual(map, prev);
  const alpha = read(symbols).symbols.alpha;
  profile.move({ preferences: true, handwriting: true, replace: true });
  assert.deepEqual(read(dest).symbols.alpha, alpha);
  assert.deepEqual(read(dest).symbols.beta, before.symbols.beta);
  assert.equal(read(target).pressureSensitivity, 74);
  assert.equal(read(settings), null);
  assert.equal(read(symbols), null);
});

test('switches and changes in other tabs invalidate pending choices', t => {
  const { inspect, save, map, target } = setup(t);
  const profile = inspect();
  save(target, { pressureSensitivity: 23 });
  const prev = new Map(map);
  assert.throws(() => profile.move({ preferences: true }));
  const again = inspect();
  setProfileOwner('B');
  assert.throws(() => again.move({ handwriting: true }));
  assert.deepEqual(map, prev);
});

test('quota failure while writing samples restores both profiles', t => {
  const { inspect, storage, map, dest, target, save } = setup(t);
  save(target, { pressureSensitivity: 41 });
  const prev = new Map(map);
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === dest) throw new Error('quota');
    write(key, value);
  };
  assert.throws(() => inspect().move({ preferences: true, handwriting: true, replace: true }), /quota/);
  assert.deepEqual(map, prev);
});

test('invalid samples cannot silently disappear during a transfer', t => {
  const { inspect, map, save } = setup(t);
  save(symbols, { symbols: { alpha: { samples: [{}] } } });
  const prev = new Map(map);
  assert.throws(inspect);
  assert.deepEqual(map, prev);
});

test('dismissal stores only remaining categories and the library signature', t => {
  const { inspect } = setup(t);
  const library = { signature: 'nb:1|fld:2' };
  const profile = inspect();
  const partial = guestClaimSummary(library, profile, { library: true, preferences: true });
  assert.equal(partial.signature, '|handwriting');
  assert.equal(guestClaimSummary(library, null).signature, library.signature);
  assert.equal(guestClaimSummary(null, profile).hasGuestItems, true);
  assert.equal(guestClaimSummary(library, profile, {
    library: true, preferences: true, handwriting: true
  }).hasGuestItems, false);
});
