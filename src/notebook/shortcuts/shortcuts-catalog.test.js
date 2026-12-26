import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  isMacStylePlatform,
  getModifierKeyLabel,
  getShortcutGroups,
  shouldToggleShortcutsModalKey,
  HELP_MODAL_TABS,
  normalizeHelpTab,
  getAppGuideSections,
  getFilterGuideSections
} from './shortcuts-catalog.js';

describe('shortcuts-catalog', () => {
  it('uses ⌘ on macOS and iPadOS, and Ctrl on Windows/Linux/Android/unknown', () => {
    assert.equal(isMacStylePlatform({ os: 'macos' }), true);
    assert.equal(isMacStylePlatform({ os: 'ipados' }), true);
    assert.equal(getModifierKeyLabel({ os: 'macos' }), '⌘');
    assert.equal(getModifierKeyLabel({ os: 'ipados' }), '⌘');

    for (const os of ['windows', 'linux', 'android', 'ios', 'unknown', undefined]) {
      assert.equal(isMacStylePlatform({ os }), false);
      assert.equal(getModifierKeyLabel({ os }), 'Ctrl');
    }
    assert.equal(getModifierKeyLabel(null), 'Ctrl');
  });

  it('builds the three expected shortcut groups with OS-appropriate modifier keys', () => {
    const winGroups = getShortcutGroups({ os: 'windows' });
    assert.deepEqual(winGroups.map(g => g.id), ['tools', 'edit', 'view']);

    const tools = winGroups[0].items;
    assert.deepEqual(
      tools.map(i => i.combos[0][0]),
      ['M', 'X', 'P', 'H', 'T', 'L', 'E']
    );

    const edit = winGroups[1].items;
    const undo = edit.find(i => i.id === 'edit-undo');
    const redo = edit.find(i => i.id === 'edit-redo');
    assert.deepEqual(undo?.combos, [['Ctrl', 'Z']]);
    assert.deepEqual(redo?.combos, [['Ctrl', 'Y'], ['Ctrl', 'Shift', 'Z']]);

    const view = winGroups[2].items;
    const help = view.find(i => i.id === 'view-help');
    assert.deepEqual(help?.combos, [['?']]);

    const macGroups = getShortcutGroups({ os: 'macos' });
    const macSave = macGroups[2].items.find(i => i.id === 'view-save');
    assert.deepEqual(macSave?.combos, [['⌘', 'S']]);
  });

  it('matches ? key (including Shift+?) and ignores editable fields or extra modifiers', () => {
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', shiftKey: true }), true);
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', shiftKey: false }), true);

    assert.equal(shouldToggleShortcutsModalKey({ key: '?', ctrlKey: true }), false);
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', metaKey: true }), false);
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', altKey: true }), false);
    assert.equal(shouldToggleShortcutsModalKey({ key: 'p', shiftKey: false }), false);
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', isComposing: true }), false);
    assert.equal(shouldToggleShortcutsModalKey({ key: '?', defaultPrevented: true }), false);

    assert.equal(
      shouldToggleShortcutsModalKey({
        key: '?',
        shiftKey: true,
        target: { matches: (sel) => sel.includes('input') }
      }),
      false
    );
    assert.equal(
      shouldToggleShortcutsModalKey({
        key: '?',
        shiftKey: true,
        target: { isContentEditable: true }
      }),
      false
    );
    assert.equal(
      shouldToggleShortcutsModalKey({
        key: '?',
        shiftKey: true,
        target: { matches: () => false, isContentEditable: false }
      }),
      true
    );
  });

  it('normalizes help modal tabs and provides drag-and-drop, filter guide & app guide sections', () => {
    assert.deepEqual(HELP_MODAL_TABS, ['guide', 'filters', 'shortcuts']);
    assert.equal(normalizeHelpTab('guide'), 'guide');
    assert.equal(normalizeHelpTab('filters'), 'filters');
    assert.equal(normalizeHelpTab('shortcuts'), 'shortcuts');
    assert.equal(normalizeHelpTab('unknown'), 'shortcuts');
    assert.equal(normalizeHelpTab(undefined), 'shortcuts');

    const winSections = getAppGuideSections({ os: 'windows' });
    assert.deepEqual(winSections.map(s => s.id), ['drag-drop', 'shapes-math', 'touch-ink', 'library-sync']);
    assert.ok(winSections[0].items.some(i => i.title.includes('strumenti')));
    assert.ok(winSections[2].items.some(i => i.description.includes('Spessore costante')));
    assert.ok(winSections[3].items.some(i => i.description.includes('Ctrl+S')));

    const macSections = getAppGuideSections({ os: 'macos' });
    assert.ok(macSections[3].items.some(i => i.description.includes('⌘+S')));

    const filterSections = getFilterGuideSections();
    assert.deepEqual(filterSections.map(s => s.id), [
      'live-tool-stabilization',
      'input-calibration',
      'live-permanent-settings',
      'post-write-permanent',
      'live-preview',
      'visual-rendering-only'
    ]);

    const allFilterTitles = filterSections.flatMap(s => s.items.map(i => i.title));
    const expectedKeywords = [
      'Stabilizzazione live',
      'Metodo stabilizzazione live',
      'Spessore costante sullo schermo',
      'Auto-range pressione stilo',
      'Input immediato dalla penna',
      'Guardia anti-ripiegamento',
      'Anti-rimbalzo esteso',
      'Attacco dinamico penna',
      'Trapezi + cerchi',
      'Uniforma spessore',
      'Variazione spessore da velocità',
      'Pennino direzionale',
      'Ridisegno coda live',
      'Effetto cordino',
      'Smorzamento pressione',
      'Scurisci al ripasso',
      'Deduplica',
      'Fusione micro-cluster',
      'anti-jitter',
      'atterraggio',
      'Uniforma risposta allo schermo',
      'Surface / MPP',
      'inclinazione stilo',
      'Arrotondamento post-tratto',
      'Metodo post-tratto',
      'zoom-out',
      'Compattazione collineare',
      'Interpolazione curve',
      'Predizione punta',
      'pre-contatto da hover',
      'Inchiostro delegato',
      'Ottimizza tratti precedenti',
      'Mostra punti grezzi'
    ];
    for (const kw of expectedKeywords) {
      assert.ok(
        allFilterTitles.some(t => t.includes(kw)),
        `Missing filter guide item covering "${kw}"`
      );
    }
    const curve = filterSections.flatMap(s => s.items).find(item => item.title.includes('Interpolazione curve'));
    assert.match(curve.description, /B-spline/);
    const inspection = filterSections.flatMap(s => s.items).find(item => item.title === 'Mostra punti grezzi');
    assert.match(inspection.description, /Avanzate → Opzioni sviluppatore → Diagnostica/);
    for (const section of filterSections) {
      for (const item of section.items) {
        assert.ok(item.title.trim().length > 4);
        assert.ok(item.description.trim().length > 40);
        assert.ok(item.description.length <= 135, item.title);
      }
    }
  });
});
