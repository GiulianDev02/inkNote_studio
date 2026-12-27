import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  USER_CALIBRATABLE_SYMBOLS,
  createEmptyUserSymbolProfile,
  sanitizeUserSymbolProfile,
  setUserSymbolRenderPrefs,
  getUserSymbolRenderPrefs,
  upsertUserSymbolSample,
  clearUserSymbolProfile,
  DEFAULT_SYMBOL_RENDER_PREFS
} from './user-symbol-profile.js';
import {
  getRecognizedSymbolInfo,
  buildSymbolTextBox
} from './symbol-text-box.js';
import { normalizeTextBox } from '../text-helpers.js';

describe('symbol-text-box & renderPrefs', () => {
  it('maps all 39 calibratable symbols to Unicode glyphs', () => {
    assert.equal(USER_CALIBRATABLE_SYMBOLS.length, 39);
    for (const meta of USER_CALIBRATABLE_SYMBOLS) {
      const info = getRecognizedSymbolInfo(meta.id);
      assert.ok(info, `Missing recognized symbol mapping for ${meta.id}`);
      assert.equal(info.symbol, meta.symbol);
      assert.equal(info.category, meta.category);
    }
    assert.equal(getRecognizedSymbolInfo('greek_sigma_upper')?.symbol, 'Σ');
    assert.equal(getRecognizedSymbolInfo('beta_2stroke')?.symbol, 'β');
    assert.equal(getRecognizedSymbolInfo('line'), null);
  });

  it('builds compact centered textBox for vertical and wide-flat symbols', () => {
    const beta = buildSymbolTextBox({
      symbol: 'β',
      bbox: { minX: 100, maxX: 120, minY: 200, maxY: 230, w: 20, h: 30 },
      color: '#1d4ed8',
      fontFamily: 'serif'
    });
    assert.equal(beta.text, 'β');
    assert.equal(beta.isSymbol, true);
    assert.equal(beta.fontFamily, 'serif');
    assert.equal(beta.align, 'center');
    assert.equal(beta.color, '#1d4ed8');
    assert.ok(beta.width < 80, `Expected compact symbol width < 80, got ${beta.width}`);
    assert.ok(Math.abs((beta.x + beta.width * 0.5) - 110) <= 1.5);
    assert.ok(Math.abs((beta.y + beta.height * 0.5) - 215) <= 1.5);

    // Wide-flat implication arrow scales off width as well as height.
    const impl = buildSymbolTextBox({
      symbol: '⇒',
      bbox: { minX: 200, maxX: 244, minY: 300, maxY: 318, w: 44, h: 18 },
      fontFamily: 'sans'
    });
    assert.equal(impl.text, '⇒');
    assert.equal(impl.fontFamily, 'sans');
    assert.ok(impl.fontSize >= 36);

    // Normalized textBox preserves isSymbol and compact width.
    const normalized = normalizeTextBox(beta);
    assert.equal(normalized.isSymbol, true);
    assert.equal(normalized.width, beta.width);
  });

  it('persists and sanitizes renderPrefs independently of calibrated samples', () => {
    const empty = createEmptyUserSymbolProfile();
    assert.deepEqual(getUserSymbolRenderPrefs(empty), DEFAULT_SYMBOL_RENDER_PREFS);

    const updated = setUserSymbolRenderPrefs(empty, { outputMode: 'vector', fontFamily: 'mono' });
    assert.deepEqual(getUserSymbolRenderPrefs(updated), { outputMode: 'vector', fontFamily: 'mono' });

    const sanitizedInvalid = sanitizeUserSymbolProfile({
      version: 1,
      renderPrefs: { outputMode: 'bogus', fontFamily: 'comic' },
      symbols: {}
    });
    assert.deepEqual(getUserSymbolRenderPrefs(sanitizedInvalid), DEFAULT_SYMBOL_RENDER_PREFS);

    const withSample = upsertUserSymbolSample(updated, 'alpha', [[{ x: 0, y: 0 }, { x: 20, y: 20 }]]);
    assert.deepEqual(getUserSymbolRenderPrefs(withSample), { outputMode: 'vector', fontFamily: 'mono' });

    const clearedKeepingPrefs = clearUserSymbolProfile({
      preserveRenderPrefs: true,
      currentProfile: withSample
    });
    assert.deepEqual(clearedKeepingPrefs.symbols, {});
    assert.deepEqual(getUserSymbolRenderPrefs(clearedKeepingPrefs), { outputMode: 'vector', fontFamily: 'mono' });
  });
});
