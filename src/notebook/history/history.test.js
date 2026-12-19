import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../shared/core/state.js';
import { on } from '../../shared/core/events.js';
import { unpackStroke } from '../../shared/persistence/serialization.js';
import {
  resetHistory,
  pushHistory,
  flushHistory,
  coalescePostBakeHistory,
  getMaxCachedHistoryPages,
  undo,
  redo
} from './history.js';

describe('history: coalescePostBakeHistory prevents double Undo steps', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  let undoDisabled;
  let redoDisabled;
  let restoredSnaps;
  let unsubRestore;

  beforeEach(() => {
    undoDisabled = true;
    redoDisabled = true;
    restoredSnaps = [];
    globalThis.window = {};
    globalThis.document = {
      getElementById(id) {
        if (id === 'undoBtn') return { set disabled(v) { undoDisabled = v; }, get disabled() { return undoDisabled; } };
        if (id === 'redoBtn') return { set disabled(v) { redoDisabled = v; }, get disabled() { return redoDisabled; } };
        return null;
      }
    };

    state.pages = [{
      index: 0,
      pageId: 'page_hist_test_1',
      strokes: [],
      textBoxes: []
    }];
    state.activePageIndex = 0;
    state.bgPattern = 'ruled';
    state.paperColor = null;
    state.patternColor = null;
    state.showMargins = true;

    unsubRestore = on('history:restore', (snap) => {
      restoredSnaps.push(snap);
      const page = state.pages[state.activePageIndex];
      if (page) {
        page.strokes = snap.strokes.map(unpackStroke);
      }
    });

    resetHistory();
  });

  afterEach(() => {
    resetHistory();
    if (typeof unsubRestore === 'function') unsubRestore();
    state.pages = [];
    state.activePageIndex = 0;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  });

  it('replaces the committed stroke snapshot in-place after worker post-bake so 1 stroke undoes in 1 step', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 20, y: 12, pressure: 0.5 },
        { x: 30, y: 11, pressure: 0.5 },
        { x: 40, y: 15, pressure: 0.5 }
      ]
    };

    // Simula fine tratto sincrono e commit dello snapshot iniziale prima che il worker completi
    state.pages[0].strokes.push(stroke);
    pushHistory();
    flushHistory();
    assert.equal(undoDisabled, false);

    // Simula baking asincrono del worker che modifica coordinate e postBaked
    stroke.points = [
      { x: 10, y: 10, pressure: 0.5 },
      { x: 25, y: 11.5, pressure: 0.5 },
      { x: 40, y: 15, pressure: 0.5 }
    ];
    stroke.postBaked = true;

    const updated = coalescePostBakeHistory('page_hist_test_1');
    assert.equal(updated, true);

    // Un solo Undo deve riportare immediatamente la pagina a 0 tratti
    undo();
    assert.equal(restoredSnaps.length, 1);
    assert.equal(state.pages[0].strokes.length, 0);
    assert.equal(undoDisabled, true);
    assert.equal(redoDisabled, false);

    // Un solo Redo ripristina il tratto gia' post-baked
    redo();
    assert.equal(restoredSnaps.length, 2);
    assert.equal(state.pages[0].strokes.length, 1);
    assert.equal(state.pages[0].strokes[0].points.length, 3);
    assert.equal(state.pages[0].strokes[0].postBaked, true);
  });

  it('does not discard redo stack if user already undid before worker finished', () => {
    const stroke = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 30, y: 30, pressure: 0.5 }
      ]
    };
    state.pages[0].strokes.push(stroke);
    pushHistory();
    flushHistory();

    undo();
    assert.equal(state.pages[0].strokes.length, 0);
    assert.equal(redoDisabled, false);

    const updated = coalescePostBakeHistory('page_hist_test_1');
    assert.equal(updated, false);
    assert.equal(redoDisabled, false);
  });

  it('scales max cached history pages by device perf tier with balanced fallback', () => {
    assert.equal(getMaxCachedHistoryPages('low'), 20);
    assert.equal(getMaxCachedHistoryPages('balanced'), 40);
    assert.equal(getMaxCachedHistoryPages('high'), 64);
    assert.equal(getMaxCachedHistoryPages('unknown'), 40);
    assert.equal(getMaxCachedHistoryPages(), 40);
  });
});
