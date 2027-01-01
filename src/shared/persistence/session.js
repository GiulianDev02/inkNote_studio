// ============================================================
// SESSION: notebook attualmente aperto + sync + save serializzato
// ============================================================

import { state } from '../core/state.js';
import { emit } from '../core/events.js';
import { generatePageId } from '../core/helpers.js';
import { saveNotebookToDB, getActiveLibraryOwnerUid } from './db.js';
import { packEditorStrokes as packStrokes } from './serialization.js';
import { broadcastTabEvent } from '../core/tab-sync.js';
import { withPageScale } from './cad-page-scales.js';

let _getToolbarSettingsForSave = () => (_currentNotebook?.toolbarSettings ?? null);
let _normalizeTextBoxes = (list) => (Array.isArray(list) ? list : []);

export function registerSessionAdapters({ getToolbarSettingsForSave, normalizeTextBoxes } = {}) {
  if (typeof getToolbarSettingsForSave === 'function') {
    _getToolbarSettingsForSave = getToolbarSettingsForSave;
  }
  if (typeof normalizeTextBoxes === 'function') {
    _normalizeTextBoxes = normalizeTextBoxes;
  }
}

let _currentNotebook = null;
const _dirtyPageIds = new Set();
let _savingPageIds = null;
const _deletedPageIds = new Set();
let _orderDirty = false;

let _saveQueue = Promise.resolve();
let _pendingSaves = 0;
let _saveFailed = false;

export function hasUnsavedSessionChanges() {
  return Boolean(_currentNotebook && (_pendingSaves || _saveFailed || _orderDirty ||
    _dirtyPageIds.size || _deletedPageIds.size));
}

export function getCurrentNotebook() { return _currentNotebook; }

export function setCurrentNotebook(nb) {
  if (_currentNotebook && _currentNotebook !== nb) {
    emit('session:closing', {
      notebookId: _currentNotebook.id,
      discardPreviews: Boolean(_dirtyPageIds.size || _savingPageIds?.size)
    });
  }
  _savingPageIds = null;
  _currentNotebook = nb;
  _saveFailed = false;
  _dirtyPageIds.clear();
  _deletedPageIds.clear();
  _orderDirty = false;
}

export function markPageDirty(pageId) {
  if (typeof pageId === 'string' && pageId) {
    _deletedPageIds.delete(pageId);
    _dirtyPageIds.add(pageId);
  }
}

export function isPageDirty(pageId) {
  return Boolean(pageId && (_dirtyPageIds.has(pageId) || _savingPageIds?.has(pageId)));
}

export function markPageDeleted(pageId) {
  if (typeof pageId === 'string' && pageId) {
    _dirtyPageIds.delete(pageId);
    _deletedPageIds.add(pageId);
    _orderDirty = true;
  }
}

export function markOrderDirty() {
  _orderDirty = true;
}

export function syncCurrentState() {
  if (!_currentNotebook) return;
  _currentNotebook.pattern = state.bgPattern;
  _currentNotebook.toolbarSettings = _getToolbarSettingsForSave();
  _currentNotebook.lastPageIndex = state.activePageIndex;

  const prevById = new Map();
  if (Array.isArray(_currentNotebook.pages)) {
    for (const p of _currentNotebook.pages) {
      if (p && p.pageId) prevById.set(p.pageId, p);
    }
  }

  const seenIds = new Set();
  const nextPages = [];
  const nextOrder = [];

  for (let i = 0; i < state.pages.length; i++) {
    const page = state.pages[i];
    if (!page) continue;

    if (!page.pageId || seenIds.has(page.pageId)) {
      page.pageId = generatePageId();
      if (page.wrapper) page.wrapper.dataset.pageId = page.pageId;
      _dirtyPageIds.add(page.pageId);
      _orderDirty = true;
    }
    seenIds.add(page.pageId);
    nextOrder.push(page.pageId);

    const previous = prevById.get(page.pageId);
    let record = previous;
    if (_dirtyPageIds.has(page.pageId) || !previous) {
      record = {
        ...previous,
        pageId: page.pageId,
        strokes: packStrokes(page.strokes),
        textBoxes: _normalizeTextBoxes(page.textBoxes || [])
      };
      // Solo le pagine montate dichiarano il campo. null indica una
      // rimozione esplicita (anche Annulla sulla prima parete).
      if (page.inkCad === null) delete record.inkCad;
      else if (page.inkCad) record.inkCad = page.inkCad;
    }
    const scales = _currentNotebook.toolbarSettings?.cadPageScales;
    // Una mappa vuota indica il ripristino della scala ereditata; un adapter
    // senza impostazioni, invece, non deve cancellare le scale già caricate.
    const scale = scales == null ? previous?.cadScaleDenominator
      : Object.hasOwn(scales, page.pageId) ? scales[page.pageId] : undefined;
    if (previous?.cadScaleDenominator !== scale) _dirtyPageIds.add(page.pageId);
    nextPages.push(withPageScale(record, scale));
  }

  _currentNotebook.pages = nextPages;
  _currentNotebook.pageOrder = nextOrder;
}

export function saveCurrentNotebook() {
  const targetNb = _currentNotebook;
  if (!targetNb) return Promise.resolve();

  const execute = async () => {
    if (_currentNotebook !== targetNb) return Promise.resolve();

    syncCurrentState();

    const dirtyIds = Array.from(_dirtyPageIds);
    const deletedIds = Array.from(_deletedPageIds);
    const orderChanged = _orderDirty;

    _savingPageIds = new Set(dirtyIds);
    _dirtyPageIds.clear();
    _deletedPageIds.clear();
    _orderDirty = false;

    return saveNotebookToDB(targetNb, dirtyIds, {
      deletedPageIds: deletedIds,
      orderChanged
    }).then(() => {
      if (_currentNotebook === targetNb) _savingPageIds = null;
      emit('session:notebook-saved', {
        notebookId: targetNb.id,
        stamp: String(targetNb.lastEditAt || targetNb.updatedAt || ''),
        firstPageId: targetNb.pageOrder?.[0] || null,
        dirtyPageIds: dirtyIds,
        deletedPageIds: deletedIds,
        orderChanged
      });
      if (dirtyIds.length > 0 || deletedIds.length > 0 || orderChanged) {
        broadcastTabEvent('notebook:saved', {
          ownerUid: targetNb.ownerUid ?? getActiveLibraryOwnerUid(),
          notebookId: targetNb.id,
          updatedAt: targetNb.updatedAt
        });
      }
    }).catch(err => {
      if (_currentNotebook === targetNb) {
        _savingPageIds = null;
        for (const id of dirtyIds) {
          if (!_deletedPageIds.has(id)) _dirtyPageIds.add(id);
        }
        for (const id of deletedIds) {
          // An undo during the write may already have restored this page.
          if (!_dirtyPageIds.has(id)) _deletedPageIds.add(id);
        }
        if (orderChanged) _orderDirty = true;
      }
      throw err;
    });
  };

  _pendingSaves++;
  const runQueued = async () => {
    try {
      await execute();
      if (_currentNotebook === targetNb) _saveFailed = false;
    } catch (error) {
      if (_currentNotebook === targetNb) _saveFailed = true;
      throw error;
    } finally {
      _pendingSaves--;
    }
  };

  const next = _pendingSaves > 1
    ? _saveQueue.then(runQueued, runQueued)
    : runQueued();

  _saveQueue = next.catch(() => {});
  return next;
}

export function waitForPendingSaves() {
  return _saveQueue;
}
