// Work in the writing frame, in units of digit height. The caller verifies
// neighbouring digits and multi-stroke glyphs before consuming any ink.
export function decimalMark(box, points, height, bottom) {
  if (!(height > 0) || !points?.length) return null;
  const w = box.w / height, h = box.h / height;
  const cy = (box.cy - bottom) / height;
  const start = (points[0].y - bottom) / height;
  const end = (points.at(-1).y - bottom) / height;
  const down = end - start;
  if (w <= 0.44 && h <= 0.48 && Math.hypot(w, h) <= 0.56 && Math.abs(cy) <= 0.46) {
    return h >= 0.11 && down >= h * 0.55 && h > w * 0.7 ? ',' : '.';
  }
  // Longer tails start close to the baseline and descend below it.
  // A short '1' aligned with the other digits ends on the baseline.
  if (w <= 0.36 && h <= 0.88 && Math.abs(start) <= 0.31 &&
      end >= 0.17 && end <= 0.8 && down >= h * 0.68) return ',';
  // A low, narrow stroke with no reliable direction is unsafe as a digit.
  if (w <= 0.4 && h <= 0.94 && Math.abs(box.minY - bottom) < height * 0.32 &&
      box.maxY > bottom + height * 0.2) return '?';
  return null;
}
