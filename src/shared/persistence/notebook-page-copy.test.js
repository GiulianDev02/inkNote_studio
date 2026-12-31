import test from 'node:test';
import assert from 'node:assert/strict';
import { remapCadPageScales } from './cad-page-scales.js';
import { rekeyNotebookPages } from './notebook-page-copy.js';
import { computeNotebookMetaSignature, sanitizeCloudNotebookPayload,
  sanitizeToolbarSettingsForCloud } from './sync/sync-helpers.js';
import { pageCadScale } from '../../notebook/tools/cad/cad-scale.js';

function notebook() {
  return {
    id: 'nb_test', pageOrder: ['pg_B', 'pg_A', 'pg_C'],
    toolbarSettings: { cadScaleDenominator: 100, cadPageScales: { pg_A: 50, pg_C: 100, deleted: 20 },
      pageOrientation: 'landscape', cadUnit: 'cm' },
    pages: [
      { pageId: 'pg_B', strokes: [], textBoxes: [{ text: 'nota' }] },
      { pageId: 'pg_A', notebookId: 'nb_test', pageIndex: 1, strokes: [{ tool: 'pen' }] },
      { pageId: 'pg_C', strokes: [], textBoxes: [] }
    ]
  };
}

test('Duplicazione, ricezione e copia locale di un conflitto mantengono le sole scale esplicite', () => {
  const src = notebook();
  const copy = rekeyNotebookPages(src);
  assert.deepEqual(src, notebook());
  assert.equal(copy.pageCount, 3);
  assert.deepEqual(copy.pageOrder, copy.pages.map(p => p.pageId));
  assert.equal(new Set([...src.pageOrder, ...copy.pageOrder]).size, 6);
  const [, a, c] = copy.pageOrder;
  assert.deepEqual(copy.toolbarSettings.cadPageScales, { [a]: 50, [c]: 100 });
  assert.equal(copy.toolbarSettings.cadUnit, 'cm');
  assert.equal(copy.pages[0].textBoxes[0].text, 'nota');
  assert.deepEqual(copy.pages[1], { pageId: a, strokes: [{ tool: 'pen' }], textBoxes: [] });
  assert.deepEqual(copy.pages.map(p => pageCadScale(copy.toolbarSettings, p)), [100, 50, 100]);
  copy.toolbarSettings.cadScaleDenominator = 200;
  assert.deepEqual(copy.pages.map(p => pageCadScale(copy.toolbarSettings, p)), [200, 50, 100]);
  assert.equal(src.toolbarSettings.cadScaleDenominator, 100);
});

test('Gli ID delle pagine hanno precedenza sull’ordine salvato, usato solo per pagine prive di ID', () => {
  const src = notebook();
  src.pages = [src.pages[1], src.pages[0], {}];
  const copy = rekeyNotebookPages(src);
  assert.deepEqual(copy.toolbarSettings.cadPageScales, { [copy.pageOrder[0]]: 50, [copy.pageOrder[2]]: 100 });
});

test('Copia ottimizzata: l’ordine di lettura determina la corrispondenza, non l’ordine delle scale', () => {
  const { toolbarSettings, pageOrder } = notebook();
  const result = remapCadPageScales(toolbarSettings, pageOrder, ['n1', 'n2', 'n3']);
  assert.deepEqual(result.cadPageScales, { n2: 50, n3: 100 });
  assert.equal(result.pageOrientation, 'landscape');
  assert.deepEqual(remapCadPageScales({ cadPageScales: { bad: -1, constructor: 50 } },
    ['bad', 'constructor'], ['x', 'y']).cadPageScales, {});
  assert.equal(remapCadPageScales(null, [], []), null);
  const empty = rekeyNotebookPages({ pages: [], toolbarSettings });
  assert.equal(empty.pageCount, 1);
  assert.deepEqual(empty.toolbarSettings.cadPageScales, {});
  assert.equal(pageCadScale(empty.toolbarSettings, empty.pages[0]), 100);
});

test('La sincronizzazione conserva orientamento, scala e identità anche dopo la copia', () => {
  const copy = { id: 'nb_copy', ...rekeyNotebookPages(notebook()) };
  const cloud = sanitizeCloudNotebookPayload({ notebook: copy, ownerUid: 'owner' });
  const settings = sanitizeToolbarSettingsForCloud(cloud.toolbarSettings);
  assert.equal(settings.pageOrientation, 'landscape');
  assert.deepEqual(cloud.pageOrder, copy.pageOrder);
  assert.deepEqual(settings.cadPageScales, copy.toolbarSettings.cadPageScales);
  assert.deepEqual(copy.pages.map(p => pageCadScale(settings, p)), [100, 50, 100]);
  const signature = computeNotebookMetaSignature(copy);
  assert.notEqual(computeNotebookMetaSignature({ ...copy,
    toolbarSettings: { ...settings, pageOrientation: 'portrait' } }), signature);
  copy.toolbarSettings.cadPageScales[copy.pageOrder[1]] = 25;
  assert.notEqual(computeNotebookMetaSignature(copy), signature);
  assert.deepEqual(sanitizeToolbarSettingsForCloud({ pageOrientation: 'portrait' }), sanitizeToolbarSettingsForCloud({}));
  assert.deepEqual(sanitizeToolbarSettingsForCloud({ pageOrientation: 'invalid' }), sanitizeToolbarSettingsForCloud({}));
});
