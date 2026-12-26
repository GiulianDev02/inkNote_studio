// Prefer observed samples to a platform or model whitelist. A browser may
// expose twist=0 even when the digitizer has no rotation sensor.
export function normalizedTwist(value) {
  return Number.isFinite(value) ? ((value % 360) + 360) % 360 : 0;
}

export function interpolatedTwist(a, b, t) {
  const start = normalizedTwist(a);
  const delta = ((normalizedTwist(b) - start + 540) % 360) - 180;
  return normalizedTwist(start + delta * t);
}

export function isGrainSeed(seed) {
  return Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff;
}

export function pencilSeed(x, y, size) {
  return (((x * 100) | 0) ^ ((y * 100) | 0) ^ (((size || 0) * 97) | 0) ^ 0x5F3759DF) >>> 0;
}

export const PENCIL_HARDNESS_GRADES = Object.freeze(['3H', '2H', 'H', 'HB', 'B', '2B', '4B']);
export const DEFAULT_PENCIL_HARDNESS = 'HB';

export function normalizePencilHardness(value) {
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (PENCIL_HARDNESS_GRADES.includes(upper)) return upper;
  }
  return DEFAULT_PENCIL_HARDNESS;
}

