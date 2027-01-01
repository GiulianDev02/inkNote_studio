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
  // Il bus non restituisce una funzione di disiscrizione: un solo listener
  // per la suite, altrimenti ogni test riceve anche gli eventi dei precedenti.
  on('history:restore', (snap) => {
    restoredSnaps.push(snap);
    const page = state.pages[state.activePageIndex];
    if (page) {
      page.strokes = snap.strokes.map(unpackStroke);
      page.inkCad = snap.inkCad;
    }
  });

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

    resetHistory();
  });

  afterEach(() => {
    resetHistory();
    state.pages = [];
    state.activePageIndex = 0;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  });

  it('ripristina la prima parete, la quota e la rimozione senza duplicare i passaggi', () => {
    const page = state.pages[0];
    const line = { segments: [{ id: 'muro' }], constraints: [] };
    const quoted = { ...line, constraints: [{ type: 'length', seg: 'muro', value: 4200 }] };
    for (const doc of [line, quoted, quoted, null]) {
      page.inkCad = doc;
      pushHistory({ immediate: true });
    }
    undo(); undo(); undo();
    redo(); redo(); redo();
    assert.deepEqual(restoredSnaps.map(s => s.inkCad), [quoted, line, null, line, quoted, null]);
    assert.equal(restoredSnaps[0].inkCad, quoted);
    assert.ok(restoredSnaps.every(s => s.strokes.length === 0));
  });

  it('distingue la scala ereditata da una scala esplicita identica anche nei delta successivi', () => {
    const saved = state.cadPageScales;
    try {
      state.cadPageScales = {};
      resetHistory();
      state.cadPageScales = { page_hist_test_1: 100 };
      pushHistory({ immediate: true });
      state.cadPageScales = {};
      pushHistory({ immediate: true });
      undo();
      undo();
      redo();
      redo();
      assert.deepEqual(restoredSnaps.map(s => s.cadScale), [100, null, 100, null]);
    } finally { state.cadPageScales = saved; }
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

  it('scales max cached history pages by device perf tier and platform with balanced fallback', () => {
    assert.equal(getMaxCachedHistoryPages('low'), 10);
    assert.equal(getMaxCachedHistoryPages('balanced'), 20);
    assert.equal(getMaxCachedHistoryPages('high'), 32);
    assert.equal(getMaxCachedHistoryPages('unknown'), 20);
    assert.equal(getMaxCachedHistoryPages(), 20);

    assert.equal(getMaxCachedHistoryPages('low', { isIOS: true }), 8);
    assert.equal(getMaxCachedHistoryPages('balanced', { isIOS: true }), 12);
    assert.equal(getMaxCachedHistoryPages('high', { isIOS: true }), 16);
    assert.equal(getMaxCachedHistoryPages('high', { isAndroid: true }), 16);
  });

  it('records one Undo/Redo step per rapid stroke when using immediate mode', () => {
    const mk = (x) => ({
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x, y: 10, pressure: 0.5 },
        { x: x + 20, y: 20, pressure: 0.5 }
      ]
    });

    state.pages[0].strokes.push(mk(10));
    pushHistory({ immediate: true });
    state.pages[0].strokes.push(mk(50));
    pushHistory({ immediate: true });
    state.pages[0].strokes.push(mk(90));
    pushHistory({ immediate: true });

    assert.equal(state.pages[0].strokes.length, 3);

    undo();
    assert.equal(state.pages[0].strokes.length, 2);
    undo();
    assert.equal(state.pages[0].strokes.length, 1);
    undo();
    assert.equal(state.pages[0].strokes.length, 0);
    assert.equal(undoDisabled, true);

    redo();
    assert.equal(state.pages[0].strokes.length, 1);
    redo();
    assert.equal(state.pages[0].strokes.length, 2);
    redo();
    assert.equal(state.pages[0].strokes.length, 3);
    assert.equal(redoDisabled, true);
  });

  it('flushes a pending debounced edit separately before committing an immediate stroke', () => {
    const s1 = {
      tool: 'pen',
      color: '#000000',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 20, y: 20, pressure: 0.5 }
      ]
    };
    const s2 = {
      tool: 'pen',
      color: '#111111',
      size: 3,
      opacity: 1,
      style: 'solid',
      points: [
        { x: 40, y: 10, pressure: 0.5 },
        { x: 50, y: 20, pressure: 0.5 }
      ]
    };

    // Primo tratto immediato
    state.pages[0].strokes.push(s1);
    pushHistory({ immediate: true });

    // Simula cancellazione gomma (debounced) seguita subito dal passaggio a penna e nuovo tratto
    state.pages[0].strokes.pop();
    pushHistory({ delayMs: 260 });
    flushHistory();
    state.pages[0].strokes.push(s2);
    pushHistory({ immediate: true });

    assert.equal(state.pages[0].strokes.length, 1);
    undo();
    assert.equal(state.pages[0].strokes.length, 0);
    undo();
    assert.equal(state.pages[0].strokes.length, 1);
    assert.equal(state.pages[0].strokes[0].color, '#000000');
  });

  it('detects in-place stroke coordinate edits with the WeakMap stroke hash cache', () => {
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
    pushHistory({ immediate: true });

    // Simula spostamento lazo in-place sui punti (+ invalidateStrokeBBox che azzera _packedCache)
    stroke.points[0].x += 50;
    stroke.points[1].x += 50;
    stroke._packedCache = null;
    pushHistory({ immediate: true });

    undo();
    assert.equal(state.pages[0].strokes.length, 1);
    assert.equal(state.pages[0].strokes[0].points[0].x, 10);
    redo();
    assert.equal(state.pages[0].strokes[0].points[0].x, 60);
  });
});
