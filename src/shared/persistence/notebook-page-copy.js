import { generatePageId } from '../core/helpers.js';
import { legacyPageScales, migratePageScale, toolbarWithPageScales } from './cad-page-scales.js';

// Libreria, ricezione e conflitti partono da pagine già caricate in memoria.
// Riassegna le identità senza duplicare di nuovo i buffer dei tratti.
export function rekeyNotebookPages(notebook) {
  const source = notebook.pages || [];
  const legacy = legacyPageScales(notebook);
  const pages = source.map((p, index) => {
    const original = p?.pageId ? p : { ...p, pageId: notebook.pageOrder?.[index] };
    const page = { ...migratePageScale(original, legacy), pageId: generatePageId() };
    delete page.pageIndex;
    delete page.notebookId;
    if (!Array.isArray(page.strokes)) page.strokes = [];
    if (!Array.isArray(page.textBoxes)) page.textBoxes = [];
    return page;
  });
  if (!pages.length) pages.push({ pageId: generatePageId(), strokes: [], textBoxes: [] });
  const pageOrder = pages.map(p => p.pageId);
  const toolbarSettings = toolbarWithPageScales(notebook.toolbarSettings, pages);
  return { pages, pageOrder, pageCount: pages.length, toolbarSettings: toolbarSettings ?? null };
}
