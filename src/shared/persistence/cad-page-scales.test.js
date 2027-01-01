import test from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../core/state.js';
import { pageCadScale } from '../../notebook/tools/cad/cad-scale.js';
import { legacyPageScales, localToolbarSettings, migratePageScale, toolbarForExchange,
  toolbarWithPageScales, withPageScale } from './cad-page-scales.js';
import { rekeyNotebookPages } from './notebook-page-copy.js';
import { computeNotebookMetaSignature, sanitizeCloudNotebookPayload } from './sync/sync-helpers.js';
import { isPageDirty, registerSessionAdapters, setCurrentNotebook, syncCurrentState } from './session.js';

function oldNotebook() {
  const pageOrder = ['pg_A', 'pg_B', 'pg_C'];
  return {
    id: 'nb_test', formatVersion: 4, pageOrder,
    toolbarSettings: { cadScaleDenominator: 100, cadPageScales: { pg_C: 100, pg_A: 50, gone: 10 } },
    pages: pageOrder.map(pageId => ({ pageId, strokes: [{ packed: new Float32Array([1, 2]) }], textBoxes: [] }))
  };
}

function migrate(nb) {
  const legacy = legacyPageScales(nb);
  return { ...nb, formatVersion: 5, toolbarSettings: localToolbarSettings(nb.toolbarSettings),
    pages: nb.pages.map(page => migratePageScale(page, legacy)) };
}

test('Dal formato 4 al 5: cambia solo chi eredita la scala; nessun tratto viene riconvertito', () => {
  const old = oldNotebook();
  const saved = migrate(old);
  assert.deepEqual(saved.toolbarSettings, { cadScaleDenominator: 100 });
  assert.equal(saved.pages[0].strokes, old.pages[0].strokes);
  assert.equal(saved.pages[1], old.pages[1]);
  assert.equal(Object.hasOwn(saved.pages[1], 'cadScaleDenominator'), false);
  assert.deepEqual(saved.pages.map(page => pageCadScale(saved.toolbarSettings, page)), [50, 100, 100]);
  saved.toolbarSettings.cadScaleDenominator = 200;
  assert.deepEqual(saved.pages.map(page => pageCadScale(saved.toolbarSettings, page)), [50, 200, 100]);
  assert.deepEqual(migrate(saved), saved);
  assert.deepEqual(old, oldNotebook());
});

test('Prima la pagina, poi la mappa legacy. Dopo la migrazione la mappa non riattiva scale rimosse', () => {
  const old = oldNotebook();
  old.pages[0].cadScaleDenominator = 25.5;
  assert.equal(pageCadScale(old.toolbarSettings, old.pages[0]), 25.5);
  const local = migrate(old);
  assert.equal(local.pages[0].cadScaleDenominator, 25.5);
  local.pages[0] = withPageScale(local.pages[0], undefined);
  local.toolbarSettings = old.toolbarSettings;
  assert.deepEqual(toolbarForExchange(local).cadPageScales, { pg_C: 100 });
  assert.deepEqual(migrate(local).pages, local.pages);
  assert.throws(() => migratePageScale({ pageId: 'pg_A', cadScaleDenominator: null }, { pg_A: 50 }), RangeError);
});

test('Errore su una pagina: nessuna modifica al sorgente; il tentativo si può ripetere', () => {
  const old = oldNotebook();
  old.pages[2].cadScaleDenominator = Infinity;
  const before = structuredClone(old);
  assert.throws(() => migrate(old), RangeError);
  assert.deepEqual(old, before);
  delete old.pages[2].cadScaleDenominator;
  assert.deepEqual(migrate(old), migrate(oldNotebook()));
});

test('Copia e scambio: ID nuovi, firma coerente con la lettura per indice e sensibile alla sola scala', () => {
  const local = migrate(oldNotebook());
  const copy = rekeyNotebookPages(local);
  assert.deepEqual(copy.pages.map(p => p.cadScaleDenominator), [50, undefined, 100]);
  assert.deepEqual(copy.toolbarSettings.cadPageScales, { [copy.pageOrder[0]]: 50, [copy.pageOrder[2]]: 100 });
  const settings = toolbarForExchange(local);
  assert.deepEqual(settings.cadPageScales, { pg_A: 50, pg_C: 100 });
  const remote = sanitizeCloudNotebookPayload({ notebook: local, ownerUid: 'owner' });
  assert.deepEqual(remote.toolbarSettings.cadPageScales, settings.cadPageScales);
  const signature = computeNotebookMetaSignature(local);
  assert.equal(computeNotebookMetaSignature({ ...local, pages: undefined, toolbarSettings: settings }), signature);
  local.pages[0].cadScaleDenominator = 25;
  assert.notEqual(computeNotebookMetaSignature(local), signature);
});

test('Sessione: rimuovere una scala prima del primo salvataggio non la fa ricomparire e non altera le altre pagine', () => {
  const nb = oldNotebook();
  nb.pages = nb.pages.map(p => migratePageScale(p, legacyPageScales(nb)));
  const before = nb.pages.slice();
  const previous = state.pages;
  state.pages = nb.pages.map(p => ({ pageId: p.pageId }));
  setCurrentNotebook(nb);
  registerSessionAdapters({ getToolbarSettingsForSave: () => ({ cadScaleDenominator: 200, cadPageScales: { pg_C: 100 } }) });
  try {
    syncCurrentState();
    assert.ok(isPageDirty('pg_A'));
    assert.equal(isPageDirty('pg_B'), false);
    assert.equal(isPageDirty('pg_C'), false);
    assert.equal(nb.pages[0].strokes, before[0].strokes);
    assert.equal(nb.pages[1], before[1]);
    assert.deepEqual(toolbarWithPageScales(nb.toolbarSettings, migrate(nb).pages).cadPageScales, { pg_C: 100 });
  } finally {
    state.pages = previous;
    setCurrentNotebook(null);
  }
});
