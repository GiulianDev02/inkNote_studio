import { MIN_CAD_SCALE_DENOMINATOR, MAX_CAD_SCALE_DENOMINATOR } from '../../notebook/tools/cad/cad-scale.js';

// Dal formato 5 la scala esplicita vive nella pagina. La mappa rimane una
// proiezione per editor, backup v2 e scambio con i client esistenti.
export const PAGE_SCALE_FORMAT = 5;

export function validPageScale(value) {
  return Number.isFinite(value) && value >= MIN_CAD_SCALE_DENOMINATOR && value <= MAX_CAD_SCALE_DENOMINATOR;
}

export function legacyPageScales(notebook) {
  return notebook?.formatVersion >= PAGE_SCALE_FORMAT
    ? {} : normalizeCadPageScales(notebook?.toolbarSettings?.cadPageScales);
}

export function localToolbarSettings(settings) {
  if (!settings) return null;
  const copy = { ...settings };
  delete copy.cadPageScales;
  return copy;
}

// Non materializzare il valore predefinito. Anche una scala esplicita
// uguale a quella del quaderno deve sopravvivere a un cambio successivo.
export function withPageScale(page, scale) {
  if (scale === undefined) {
    if (!Object.hasOwn(page, 'cadScaleDenominator')) return page;
    const copy = { ...page };
    delete copy.cadScaleDenominator;
    return copy;
  }
  if (!validPageScale(scale)) throw new RangeError('Scala della pagina non valida');
  return page.cadScaleDenominator === scale ? page : { ...page, cadScaleDenominator: scale };
}

export function migratePageScale(page, legacy) {
  if (Object.hasOwn(page, 'cadScaleDenominator')) {
    if (!validPageScale(page.cadScaleDenominator)) throw new RangeError('Scala della pagina non valida');
    return page;
  }
  return Object.hasOwn(legacy, page.pageId) ? withPageScale(page, legacy[page.pageId]) : page;
}

export function toolbarWithPageScales(settings, pages) {
  const entries = [];
  for (const page of pages) {
    if (Object.hasOwn(page, 'cadScaleDenominator')) entries.push([page.pageId, page.cadScaleDenominator]);
  }
  if (!settings && !entries.length) return null;
  return { ...settings, cadPageScales: Object.fromEntries(entries) };
}

export function normalizeCadPageScales(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter(([id, n]) =>
    id && !Object.hasOwn(Object.prototype, id) && validPageScale(n)));
}

// I backup v2 e il cloud usano ancora la mappa. Con le sole intestazioni
// della sync viene invece fornita la proiezione già letta dall'indice.
export function toolbarForExchange(notebook) {
  return notebook?.formatVersion >= PAGE_SCALE_FORMAT && Array.isArray(notebook.pages)
    ? toolbarWithPageScales(notebook.toolbarSettings, notebook.pages)
    : notebook?.toolbarSettings ?? null;
}
