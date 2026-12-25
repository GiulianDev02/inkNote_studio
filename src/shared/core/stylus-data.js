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
