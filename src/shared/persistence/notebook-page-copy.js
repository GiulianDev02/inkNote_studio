import { generatePageId } from '../core/helpers.js';
import { remapCadPageScales } from './cad-page-scales.js';

// Libreria, ricezione e conflitti partono da pagine già caricate in memoria.
// Riassegna le identità senza duplicare di nuovo i buffer dei tratti.
export function rekeyNotebookPages(notebook) {
  const source = notebook.pages || [];
  const pages = source.map(p => {
    const page = { ...p, pageId: generatePageId() };
    delete page.pageIndex;
    delete page.notebookId;
    if (!Array.isArray(page.strokes)) page.strokes = [];
    if (!Array.isArray(page.textBoxes)) page.textBoxes = [];
    return page;
  });
  if (!pages.length) pages.push({ pageId: generatePageId(), strokes: [], textBoxes: [] });
  const pageOrder = pages.map(p => p.pageId);
  const sourceIds = source.map((p, i) => p?.pageId || notebook.pageOrder?.[i]);
  const toolbarSettings = remapCadPageScales(notebook.toolbarSettings, sourceIds, pageOrder);
  return { pages, pageOrder, pageCount: pages.length, toolbarSettings: toolbarSettings ?? null };
}
