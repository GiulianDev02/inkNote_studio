import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeTextBox, toggleTextListPrefix } from './text-helpers.js';

test('normalizeTextBox normalizes underline, strikethrough, highlightColor and lineHeight', () => {
  const defaults = normalizeTextBox({ text: 'Ciao', x: 10, y: 20 });
  assert.equal(defaults.underline, false);
  assert.equal(defaults.strikethrough, false);
  assert.equal(defaults.highlightColor, null);
  assert.equal(defaults.lineHeight, 1.35);

  const styled = normalizeTextBox({
    text: 'Testo evidenziato',
    x: 0,
    y: 0,
    underline: true,
    strikethrough: true,
    highlightColor: '#FEF',
    lineHeight: 1.75
  });
  assert.equal(styled.underline, true);
  assert.equal(styled.strikethrough, true);
  assert.equal(styled.highlightColor, '#ffeeff');
  assert.equal(styled.lineHeight, 1.75);

  const invalid = normalizeTextBox({
    text: 'Fallback',
    highlightColor: 'not-a-hex',
    lineHeight: 99
  });
  assert.equal(invalid.highlightColor, null);
  assert.equal(invalid.lineHeight, 1.35);
});

test('toggleTextListPrefix handles empty text, bullets, numbering and toggling off', () => {
  assert.deepEqual(toggleTextListPrefix('', 'bullet', 0, 0), {
    text: '• ',
    selectionStart: 2,
    selectionEnd: 2
  });

  assert.deepEqual(toggleTextListPrefix('', 'number', 0, 0), {
    text: '1. ',
    selectionStart: 3,
    selectionEnd: 3
  });

  const addedBullets = toggleTextListPrefix('Prima\nSeconda', 'bullet', 0, 13);
  assert.equal(addedBullets.text, '• Prima\n• Seconda');

  const removedBullets = toggleTextListPrefix(addedBullets.text, 'bullet', 0, addedBullets.text.length);
  assert.equal(removedBullets.text, 'Prima\nSeconda');

  const switchedToNumbers = toggleTextListPrefix('• Uno\n• Due', 'number', 0, 11);
  assert.equal(switchedToNumbers.text, '1. Uno\n2. Due');

  const removedNumbers = toggleTextListPrefix(switchedToNumbers.text, 'number', 0, switchedToNumbers.text.length);
  assert.equal(removedNumbers.text, 'Uno\nDue');
});
