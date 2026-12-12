/**
 * @module notebook/tools/shapes/recognition-scale
 *
 * Helper puri per normalizzare gesti, scarabocchio e riconoscimento forme/simboli
 * dalle coordinate logiche della pagina A4 ai pixel CSS fisici sullo schermo
 * (`scale / relPhysicalDensity`), così soglie spaziali e di velocità risultano
 * identiche a qualsiasi livello di zoom (50%..400%) e su qualsiasi densità schermo.
 */

import { resolveRelativePhysicalDensity } from '../../../shared/core/platform.js';

function _resolveFamily(familyOrPlatform) {
  const raw = (familyOrPlatform && typeof familyOrPlatform === 'object')
    ? familyOrPlatform.family
    : familyOrPlatform;
  if (raw === 'ios' || raw === 'android') return raw;
  return 'desktop';
}

export function resolveRecognitionPhysScale({
  scale = 1.0,
  platform = 'desktop',
  physicalDensityRatio = null
} = {}) {
  const family = _resolveFamily(platform);
  const safeScale = Math.max(
    0.25,
    Math.min(4.5, Number.isFinite(scale) && scale > 0 ? scale : 1.0)
  );
  const relPhys = resolveRelativePhysicalDensity(family, physicalDensityRatio);
  return safeScale / relPhys;
}

export function scalePointToRecognitionSpace(pt, physScale = 1.0) {
  if (!pt || Math.abs(physScale - 1.0) < 1e-4) return pt;
  return {
    ...pt,
    x: pt.x * physScale,
    y: pt.y * physScale
  };
}

export function unscalePointFromRecognitionSpace(pt, physScale = 1.0) {
  if (!pt || Math.abs(physScale - 1.0) < 1e-4) return pt;
  const inv = 1 / physScale;
  return {
    ...pt,
    x: pt.x * inv,
    y: pt.y * inv
  };
}

export function scalePointsToRecognitionSpace(points, physScale = 1.0) {
  if (!Array.isArray(points) || Math.abs(physScale - 1.0) < 1e-4) return points;
  const out = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    out[i] = p ? { ...p, x: p.x * physScale, y: p.y * physScale } : p;
  }
  return out;
}

export function unscalePointsFromRecognitionSpace(points, physScale = 1.0) {
  if (!Array.isArray(points) || Math.abs(physScale - 1.0) < 1e-4) return points;
  const inv = 1 / physScale;
  const out = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    out[i] = p ? { ...p, x: p.x * inv, y: p.y * inv } : p;
  }
  return out;
}
