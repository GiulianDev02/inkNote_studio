import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBackupVersion, checkExchange, checkNotebookFormat, CompatibilityError,
  CURRENT_NOTEBOOK_FORMAT, protectedSyncIds
} from './compatibility.js';
import {
  SYNC_MODE_BIDIRECTIONAL, SYNC_MODE_PULL_CLOUD, reconcileSyncSets,
  clearAllLocalTombstones, loadLocalTombstones, recordLocalDeletion
} from './sync/sync-helpers.js';

const needsUpdate = error => error instanceof CompatibilityError && error.requiresUpdate;
const localOnly = error => error instanceof CompatibilityError && !error.requiresUpdate;
const future = CURRENT_NOTEBOOK_FORMAT + 1;

test('Versione del quaderno distinta da quella del backup e del rilievo', () => {
  for (const formatVersion of [undefined, 4, CURRENT_NOTEBOOK_FORMAT]) {
    checkExchange({ formatVersion, pages: [{ cadScaleDenominator: 50 }] });
  }
  assert.throws(() => checkNotebookFormat({ formatVersion: future }), needsUpdate);
  assert.throws(() => checkNotebookFormat({ inkCadVersion: 2 }), needsUpdate);
  assert.throws(() => checkNotebookFormat({ inkCad: { version: 2 } }), needsUpdate);
  assert.throws(() => checkExchange({ pages: [{ inkCad: { version: 2 } }] }), needsUpdate);
  assert.throws(() => checkExchange({ pages: [{ formatVersion: future }] }), needsUpdate);
  for (const version of [1, 2]) checkBackupVersion(version, 2);
  assert.throws(() => checkBackupVersion(3, 2), needsUpdate);
  assert.throws(() => checkBackupVersion(0, 2), error => !(error instanceof CompatibilityError));
});

test('Il canale tradizionale non può perdere un rilievo, nemmeno se vuoto o illeggibile', () => {
  checkNotebookFormat({ inkCadVersion: 1 });
  assert.throws(() => checkExchange({ inkCadVersion: 1 }), localOnly);
  for (const inkCad of [null, undefined, {}, { version: 1 }]) {
    assert.throws(() => checkExchange({ pages: [{}, { inkCad }] }), localOnly);
  }
  assert.throws(() => checkExchange({ inkCadVersion: 0 }), localOnly);
  checkExchange({ toolbarSettings: { cadPageScales: { A: 50 } } });
});

for (const mode of [SYNC_MODE_BIDIRECTIONAL, SYNC_MODE_PULL_CLOUD]) {
  test('Protegge entrambi i lati prima di conflitti e cancellazioni, lasciando passare le note: ' + mode, () => {
    const localItems = [{ id: 'a', inkCadVersion: 1 }, { id: 'b' }, { id: 'c', formatVersion: future },
      { id: 'd', inkCadVersion: 1 }, { id: 'solo_locale', inkCadVersion: 1 }];
    const cloudItems = [{ id: 'a', deleted: true }, { id: 'b', formatVersion: future },
      { id: 'c' }, { id: 'd', formatVersion: future }, { id: 'eliminato', inkCadVersion: 1 }, { id: 'note' }];
    const excludedIds = protectedSyncIds(localItems, cloudItems);
    assert.equal(excludedIds.size, 6);
    assert.ok(needsUpdate(excludedIds.get('d')));
    const actions = reconcileSyncSets({
      mode, localItems, cloudItems, excludedIds, localTombstones: { eliminato: Date.now() }
    });
    assert.deepEqual(actions.map(a => [a.id, a.action]), [['note', 'download']]);
  });
}

test('Ripristino cloud: conservare le cancellazioni in sospeso degli esclusi', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  for (const id of ['cad', 'note']) recordLocalDeletion('notebooks', id, 1000, 'utente', storage);
  clearAllLocalTombstones('utente', storage, new Set(['cad']));
  assert.deepEqual(loadLocalTombstones('utente', storage).notebooks, { cad: 1000 });
});
