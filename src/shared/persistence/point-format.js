// Local stroke format. All samples retain the same Float32 precision as v1.
// Four channels: x, y, pressure, speed. Six: x, y, pressure, tiltX, tiltY, speed.
// Mixed devices within one stroke keep the original seven-channel layout.
export const LEGACY_STRIDE = 7;

export function pointStride(s) {
  return s.pointFormat === 2 ? s.stride : LEGACY_STRIDE;
}

export function deviceCode(type) {
  switch (type) {
    case 'touch': return 1;
    case 'mouse': return 2;
    case 'eraser': return 3;
    default: return 0;
  }
}

export function copyLayout(s, dest) {
  if (s.pointFormat !== 2) return dest;
  dest.pointFormat = 2;
  dest.stride = s.stride;
  dest.pointer = s.pointer;
  if (s.fixedTiltX) dest.fixedTiltX = s.fixedTiltX;
  if (s.fixedTiltY) dest.fixedTiltY = s.fixedTiltY;
  if (s.fixedTwist) dest.fixedTwist = s.fixedTwist;
  return dest;
}

export function chooseLayout(points, omitTilt) {
  if (!points.length) return null;
  const first = points[0];
  const pointer = deviceCode(first.pointerType);
  const x = omitTilt ? 0 : Math.fround(first.tiltX || 0);
  const y = omitTilt ? 0 : Math.fround(first.tiltY || 0);
  let varying = false;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (deviceCode(p.pointerType) !== pointer) return null;
    if (!omitTilt && !varying && (Math.fround(p.tiltX || 0) !== x || Math.fround(p.tiltY || 0) !== y)) varying = true;
  }
  return { pointFormat: 2, stride: varying ? 6 : 4, pointer,
    fixedTiltX: varying ? 0 : x, fixedTiltY: varying ? 0 : y };
}

export function storeTwist(dest, twist) {
  if (!twist) return;
  if (dest.pointFormat === 2 && twist.every(v => v === twist[0])) {
    if (twist[0]) dest.fixedTwist = twist[0];
  } else dest.twist = twist;
}

// Adapt to the established transport and worker layouts without creating
// point objects or transferring memory owned by the open notebook.
export function copyChannels(source, out, offset = 0, destStride = LEGACY_STRIDE) {
  const b = source.packed;
  const stride = pointStride(source);
  for (let i = 0; i < source.count; i++) {
    const j = i * stride, k = offset + i * destStride;
    out[k] = b[j];
    out[k+1] = b[j+1];
    out[k+2] = b[j+2];
    out[k+3] = stride === 4 ? source.fixedTiltX || 0 : b[j+3];
    out[k+4] = stride === 4 ? source.fixedTiltY || 0 : b[j+4];
    out[k+5] = b[j + (stride === 4 ? 3 : 5)];
    out[k+6] = stride === 7 ? b[j+6] : source.pointer;
  }
  return out;
}

// Used only when explicitly converting old records or restoring tagged cloud data.
// Preserve even historically unused tilt. No device-specific defaults on import.
export function compactLegacy(s) {
  if (s.pointFormat === 2 || !s.count) return s;
  if (s.pointFormat != null) throw new Error('Aggiorna InkNote per leggere questi tratti.');
  const b = s.packed;
  const pointer = b[6];
  let varying = false;
  for (let j = 0; j < b.length; j += LEGACY_STRIDE) {
    if (b[j+6] !== pointer) return s;
    if (b[j+3] !== b[3] || b[j+4] !== b[4]) varying = true;
  }
  const stride = varying ? 6 : 4;
  const packed = new Float32Array(s.count * stride);
  for (let i = 0; i < s.count; i++) {
    const j = i * LEGACY_STRIDE, k = i * stride;
    packed[k] = b[j];
    packed[k+1] = b[j+1];
    packed[k+2] = b[j+2];
    if (varying) {
      packed[k+3] = b[j+3];
      packed[k+4] = b[j+4];
    }
    packed[k+stride-1] = b[j+5];
  }
  const out = { ...s, packed, pointFormat: 2, stride, pointer };
  if (!varying && b[3]) out.fixedTiltX = b[3];
  if (!varying && b[4]) out.fixedTiltY = b[4];
  delete out.twist;
  storeTwist(out, s.twist);
  return out;
}

// Never hand an unknown layout to the legacy repair loop: that would silently
// reinterpret adjacent samples and could overwrite the original on autosave.
export function validateLayout(s, maxPoints, maxCoord) {
  const { stride, pointer, count, packed, twist, fixedTwist, fixedTiltX, fixedTiltY } = s;
  if (s.pointFormat !== 2) throw new Error('Aggiorna InkNote per leggere questi tratti.');
  const validTilt = v => v === undefined || (Number.isFinite(v) && Math.abs(v) <= 90);
  const validTwist = v => Number.isFinite(v) && v >= 0 && v <= 360;
  if ((stride !== 4 && stride !== 6) || !Number.isInteger(pointer) || pointer < 0 || pointer > 3 ||
      !Number.isInteger(count) || count < 1 || count > maxPoints ||
      !(packed instanceof Float32Array) || packed.length !== count * stride ||
      !validTilt(fixedTiltX) || !validTilt(fixedTiltY) ||
      (stride === 6 && (fixedTiltX !== undefined || fixedTiltY !== undefined)) ||
      (fixedTwist !== undefined && (!validTwist(fixedTwist) || twist != null)) ||
      (twist != null && (!(twist instanceof Float32Array) || twist.length !== count))) {
    throw new Error('Tratto compatto incompleto. Il quaderno non è stato modificato.');
  }
  for (let i = 0; i < count; i++) {
    const j = i * stride;
    const speed = packed[j+stride-1];
    if (!(Math.abs(packed[j]) <= maxCoord && Math.abs(packed[j+1]) <= maxCoord &&
          packed[j+2] >= 0 && packed[j+2] <= 1 && speed >= 0 && speed <= 50000) ||
        (stride === 6 && (!validTilt(packed[j+3]) || !validTilt(packed[j+4]))) ||
        (twist && !validTwist(twist[i]))) {
      throw new Error('Campione non valido. Il quaderno non è stato modificato.');
    }
  }
}
