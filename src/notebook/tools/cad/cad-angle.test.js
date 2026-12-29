import test from 'node:test';
import assert from 'node:assert/strict';
import { angleBadge, fromRadians, toRadians, normalizeAngleUnit } from './cad-angle.js';

test('angoli CAD: giro completo, angolo retto, decimali e rotazioni con segno', () => {
  assert.equal(normalizeAngleUnit('rad'), 'deg');
  assert.equal(fromRadians(Math.PI / 2, 'gon'), 100);
  assert.equal(toRadians(100, 'gon'), Math.PI / 2);
  assert.equal(fromRadians(toRadians(45, 'deg'), 'gon'), 50);
  assert.ok(Math.abs(toRadians(12.5, 'gon') - toRadians(11.25, 'deg')) < 1e-12);
  assert.equal(angleBadge(2 * Math.PI - 0.0001, 'gon'), '0 gon');
  assert.equal(angleBadge(-Math.PI / 2, 'gon'), '300 gon');
  assert.equal(angleBadge(-Math.PI / 2, 'gon', true), '-100 gon');
  assert.equal(angleBadge(Math.PI / 2, 'deg', true), '+90°');
});
