import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  clamp,
  clamp01,
  isLegacyBlackColor,
  fastHypot,
  escapeHtml,
  sanitizeDownloadFilename,
  setNonEnumerable
} from './helpers.js';

describe('core/helpers: shared numeric, color, string & object utilities', () => {
  it('clamp restricts numbers within [min, max] and clamp01 within [0, 1]', () => {
    assert.equal(clamp(-5, 0, 10), 0);
    assert.equal(clamp(4.5, 0, 10), 4.5);
    assert.equal(clamp(15, 0, 10), 10);

    assert.equal(clamp01(-0.2), 0);
    assert.equal(clamp01(0.35), 0.35);
    assert.equal(clamp01(1.4), 1);
  });

  it('isLegacyBlackColor detects empty and black legacy color representations', () => {
    assert.equal(isLegacyBlackColor(''), true);
    assert.equal(isLegacyBlackColor(null), true);
    assert.equal(isLegacyBlackColor(undefined), true);
    assert.equal(isLegacyBlackColor('#000000'), true);
    assert.equal(isLegacyBlackColor('#000'), true);
    assert.equal(isLegacyBlackColor('black'), true);

    assert.equal(isLegacyBlackColor('#ffeb3b'), false);
    assert.equal(isLegacyBlackColor('#000001'), false);
  });

  it('fastHypot, escapeHtml, sanitizeDownloadFilename and setNonEnumerable behave consistently', () => {
    assert.equal(fastHypot(3, 4), 5);
    assert.equal(escapeHtml('<a href="x">\'&</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;');
    assert.equal(sanitizeDownloadFilename(' Appunti: 2026/01? '), 'Appunti_ 2026_01_');
    assert.equal(sanitizeDownloadFilename('   ', 'quaderno'), 'quaderno');

    const obj = { a: 1 };
    setNonEnumerable(obj, '_cache', 42);
    assert.equal(obj._cache, 42);
    assert.deepEqual(Object.keys(obj), ['a']);
  });
});
