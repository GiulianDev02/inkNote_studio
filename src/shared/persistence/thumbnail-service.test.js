import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  PAGE_THUMB_W,
  PAGE_THUMB_H,
  EDITOR_THUMBNAIL_MEMORY_CACHE_LIMIT,
  LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT,
  buildPageThumbnailKey,
  buildPageThumbnailKeyForNotebook,
  registerThumbnailOffThreadRenderer,
  renderAndPersistThumbnailBatch,
  getCachedThumbnailSurface,
  storeThumbnailInMemory,
  invalidatePageThumbnail,
  invalidateNotebookThumbnails,
  syncSavedNotebookThumbnails,
  clearThumbnailMemoryCache,
  setThumbnailMemoryCacheLimit,
  getThumbnailMemoryCacheLimit,
  getPageThumbnailGeneration
} from './thumbnail-service.js';

function makeSurface(label) {
  let closed = false;
  return {
    label,
    get width() { return closed ? 0 : PAGE_THUMB_W; },
    get height() { return closed ? 0 : PAGE_THUMB_H; },
    get closed() { return closed; },
    close() { closed = true; }
  };
}

describe('thumbnail-service shared keys, LRU cache, and race safety', () => {
  beforeEach(() => {
    clearThumbnailMemoryCache();
    registerThumbnailOffThreadRenderer(null);
  });

  afterEach(() => {
    clearThumbnailMemoryCache();
    registerThumbnailOffThreadRenderer(null);
  });

  it('builds identical canonical cache keys for Library Page 1 and Pages Sidebar', () => {
    const nb = {
      id: 'nb-1',
      pattern: 'grid',
      toolbarSettings: {
        paperColor: '#f8fafc',
        patternColor: '#cbd5e1',
        showMargins: false
      }
    };

    const libKey = buildPageThumbnailKeyForNotebook(nb, 'page-1', false);
    const sidebarKey = buildPageThumbnailKey({
      notebookId: 'nb-1',
      pageId: 'page-1',
      isDarkMode: false,
      pattern: 'grid',
      paperColor: '#f8fafc',
      patternColor: '#cbd5e1',
      showMargins: false
    });

    assert.equal(libKey, sidebarKey);

    const surface = makeSurface('page-1');
    storeThumbnailInMemory(libKey, surface, {
      notebookId: 'nb-1',
      pageId: 'page-1',
      stamp: 'v1'
    });

    assert.equal(getCachedThumbnailSurface(sidebarKey, { expectedStamp: 'v1', requireStampMatch: true }), surface);
    assert.equal(getCachedThumbnailSurface(sidebarKey, { expectedStamp: 'v2', requireStampMatch: true }), null);
  });

  it('discards stale worker thumbnail render if the page was invalidated mid-render', async () => {
    const key = buildPageThumbnailKey({ notebookId: 'nb-race', pageId: 'p1', isDarkMode: false });
    const staleSurface = makeSurface('stale');
    let continueRender;

    registerThumbnailOffThreadRenderer(async (items) => {
      await new Promise((resolve) => { continueRender = resolve; });
      return [{
        key: items[0].key,
        bitmap: staleSurface,
        blob: null,
        width: PAGE_THUMB_W,
        height: PAGE_THUMB_H
      }];
    });

    const renderPromise = renderAndPersistThumbnailBatch([{
      key,
      notebookId: 'nb-race',
      pageId: 'p1',
      stamp: 's1',
      nb: { id: 'nb-race', pattern: 'ruled' },
      pageData: { pageId: 'p1', strokes: [] },
      isDarkMode: false
    }], { persist: false });

    // Wait microtask until worker started, then invalidate page mid-flight
    await new Promise((r) => setTimeout(r, 5));
    invalidatePageThumbnail('nb-race', 'p1', { persistDelete: false });
    continueRender();

    const resultMap = await renderPromise;
    assert.equal(resultMap.size, 0);
    assert.equal(staleSurface.closed, true, 'stale bitmap must be released instead of caching');
    assert.equal(getCachedThumbnailSurface(key), null);
  });

  it('releases results that arrive after leaving the view or clearing memory', async () => {
    const key = buildPageThumbnailKey({ notebookId: 'old', pageId: 'p' });
    for (const clear of [false, true]) {
      const bitmap = makeSurface('obsolete');
      let active = true;
      registerThumbnailOffThreadRenderer(async () => {
        if (clear) clearThumbnailMemoryCache();
        else active = false;
        return [{ key, bitmap }];
      });
      const result = await renderAndPersistThumbnailBatch(
        [{ key, notebookId: 'old', pageId: 'p' }], { isCurrent: () => active }
      );
      assert.equal(bitmap.closed, true);
      assert.equal(result.size, 0);
      assert.equal(getCachedThumbnailSurface(key), null);
    }
  });

  it('evicts oldest LRU memory thumbnails beyond capacity and syncs stamp after save if Page 1 stayed clean', async () => {
    const surfaces = [];
    for (let i = 0; i < 125; i++) {
      const k = buildPageThumbnailKey({ notebookId: `nb-${i}`, pageId: 'p1', isDarkMode: false });
      const s = makeSurface(`s-${i}`);
      surfaces.push({ k, s });
      storeThumbnailInMemory(k, s, { notebookId: `nb-${i}`, pageId: 'p1', stamp: 'old' });
    }

    // Oldest 5 entries evicted cleanly
    for (let i = 0; i < 5; i++) {
      assert.equal(surfaces[i].s.closed, true);
      assert.equal(getCachedThumbnailSurface(surfaces[i].k), null);
    }
    const newest = surfaces[124];
    assert.equal(newest.s.closed, false);

    // Saving notebook when Page 2 was edited updates Page 1 stamp in memory without re-rendering Page 1
    syncSavedNotebookThumbnails({
      notebookId: 'nb-124',
      stamp: 'new-stamp',
      firstPageId: 'p1',
      dirtyPageIds: ['p2'],
      deletedPageIds: []
    });
    assert.equal(
      getCachedThumbnailSurface(newest.k, { expectedStamp: 'new-stamp', requireStampMatch: true }),
      newest.s
    );

    invalidateNotebookThumbnails('nb-124', { persistDelete: false });
    assert.equal(newest.s.closed, true);
    assert.equal(getCachedThumbnailSurface(newest.k), null);
  });

  it('dynamically trims memory LRU when switching to editor cap and purges deleted page metadata', () => {
    const created = [];
    try {
      for (let i = 0; i < 60; i++) {
        const k = buildPageThumbnailKey({ notebookId: 'nb-trim', pageId: `p-${i}`, isDarkMode: false });
        const s = makeSurface(`trim-${i}`);
        created.push({ k, s });
        storeThumbnailInMemory(k, s, { notebookId: 'nb-trim', pageId: `p-${i}`, stamp: 's1' });
      }
      assert.equal(getThumbnailMemoryCacheLimit(), LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT);

      const applied = setThumbnailMemoryCacheLimit(EDITOR_THUMBNAIL_MEMORY_CACHE_LIMIT);
      assert.equal(applied, 48);

      for (let i = 0; i < 12; i++) {
        assert.equal(created[i].s.closed, true);
        assert.equal(getCachedThumbnailSurface(created[i].k), null);
      }
      for (let i = 12; i < 60; i++) {
        assert.equal(created[i].s.closed, false);
      }

      invalidatePageThumbnail('nb-trim', 'p-59', { persistDelete: false });
      assert.equal(getPageThumbnailGeneration('nb-trim', 'p-59'), 1);

      syncSavedNotebookThumbnails({
        notebookId: 'nb-trim',
        deletedPageIds: ['p-59']
      });
      assert.equal(getPageThumbnailGeneration('nb-trim', 'p-59'), 0);
    } finally {
      setThumbnailMemoryCacheLimit(LIBRARY_THUMBNAIL_MEMORY_CACHE_LIMIT);
    }
  });
});
