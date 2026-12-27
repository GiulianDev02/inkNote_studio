/**
 * @module features/persistence/serialization
 *
 * Serializzazione packed per IDB e history.
 *
 *   - campo `opacity` per stroke (0.1..1.0), fuori dal packed buffer
 *   - campo `style` per stroke ('solid' | 'dashed' | 'dashed-large' | 'dotted' | 'dash-dot')
 *   - migrazione soft: highlighter legacy nero → giallo, opacity
 *     undefined → default tool, style undefined → 'solid'
 */

import { compactLegacy, copyChannels, pointStride, copyLayout, chooseLayout, storeTwist, deviceCode } from './point-format.js';
import { setNonEnumerable, isLegacyBlackColor } from '../core/helpers.js';
import { isGrainSeed, DEFAULT_PENCIL_HARDNESS, normalizePencilHardness } from '../core/stylus-data.js';
import { repairStrokeRecord } from './notebook-repair.js';

import { PACKED_STRIDE, decodePoints, deferPoints } from './stroke-points.js';
export { PACKED_STRIDE };

const HIGHLIGHTER_DEFAULT_COLOR = '#FFEB3B';
const HIGHLIGHTER_LEGACY_OPACITY = 0.4;

function _cloneInkParamsOptional(p) {
  if (!p || typeof p !== 'object') return null;
  if (!Number.isFinite(p.lightMul) || !Number.isFinite(p.heavyMul) || !Number.isFinite(p.curve)) {
    return null;
  }
  return {
    lightMul: p.lightMul,
    heavyMul: p.heavyMul,
    curve: p.curve,
    speedWeight: Number.isFinite(p.speedWeight) ? p.speedWeight : 0.25
  };
}

function _sameInkParams(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.lightMul === b.lightMul &&
         a.heavyMul === b.heavyMul &&
         a.curve === b.curve &&
         a.speedWeight === b.speedWeight;
}

function _normalizeStrokeSmoothingAlgo(algo) {
  return (algo === 'auto' || algo === 'hybrid' || algo === 'gaussian' || algo === 'polynomial') ? algo : undefined;
}

function _normalizeStrokeCurveInterpolation(mode) {
  return (mode === 'cardinal' || mode === 'bspline' || mode === 'quadratic' || mode === 'linear') ? mode : undefined;
}

function _normalizeStrokeCurveTension(mode, tension) {
  if (mode !== 'cardinal' || !Number.isFinite(tension)) return undefined;
  const clamped = tension < 0 ? 0 : (tension > 1 ? 1 : tension);
  return Math.round(clamped * 100) / 100;
}

export function packEditorStroke(s) {
  return packStroke(s, true);
}

export function packEditorStrokes(strokes) {
  return Array.isArray(strokes) ? strokes.map(packEditorStroke) : [];
}

export function packStroke(s, editor = false) {
  if (!s) return s;
  const inkParams = _cloneInkParamsOptional(s.inkParams);
  const smoothing = Number.isFinite(s.smoothing) ? s.smoothing : undefined;
  const smoothingAlgorithm = _normalizeStrokeSmoothingAlgo(s.smoothingAlgorithm);
  const curveInterpolation = _normalizeStrokeCurveInterpolation(s.curveInterpolation);
  const curveTension = _normalizeStrokeCurveTension(curveInterpolation, s.curveTension);
  const captureScale = (Number.isFinite(s.captureScale) && s.captureScale > 0 && s.captureScale !== 1)
    ? s.captureScale
    : undefined;
  const widthScale = (Number.isFinite(s.widthScale) && s.widthScale > 0 && s.widthScale !== 1)
    ? s.widthScale
    : undefined;
  if (!s._deferredPoints && !s.points && s.packed) {
    const out = {
      tool: s.tool,
      color: s.color,
      size: s.size,
      opacity: s.opacity != null ? s.opacity : 1.0,
      style: s.style || 'solid',
      packed: s.packed,
      count: s.count != null ? s.count : ((s.packed.length / pointStride(s)) | 0)
    };
    if (smoothing !== undefined) out.smoothing = smoothing;
    if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
    if (curveInterpolation !== undefined) out.curveInterpolation = curveInterpolation;
    if (curveTension !== undefined) out.curveTension = curveTension;
    if (captureScale !== undefined) out.captureScale = captureScale;
    if (widthScale !== undefined) out.widthScale = widthScale;
    if (s.isShape) out.isShape = true;
    if (typeof s.cadGeometry === 'boolean') out.cadGeometry = s.cadGeometry;
    if (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) out.cadDimOffset = s.cadDimOffset;
    if (s.postBaked) out.postBaked = true;
    if (s.tool === 'pencil' && isGrainSeed(s.grainSeed)) out.grainSeed = s.grainSeed;
    if (s.tool === 'pencil' && s.pencilHardness) {
      const h = normalizePencilHardness(s.pencilHardness);
      if (h !== DEFAULT_PENCIL_HARDNESS) out.pencilHardness = h;
    }
    if (s.cumulativeOverlap) out.cumulativeOverlap = true;
    if (inkParams) out.inkParams = inkParams;
    if (s.twist instanceof Float32Array && s.twist.length > 0) out.twist = s.twist;
    return copyLayout(s, out);
  }
  const deferred = s._deferredPoints;
  const pts = deferred ? null : s.points;
  const n = deferred ? deferred.count : (pts ? pts.length : 0);
  const opacity = s.opacity != null ? s.opacity : 1.0;
  const style = s.style || 'solid';
  const isShape = !!s.isShape;
  const cadDimOffset = (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) ? s.cadDimOffset : undefined;

  const cached = s._packedCache;
  let hasTwist = false;
  for (let i = 0; !deferred && i < n; i++) {
    const tw = pts[i]?.twist;
    if (Number.isFinite(tw) && tw !== 0) {
      hasTwist = true;
      break;
    }
  }
  const sameTwist = (() => {
    if (deferred) return true;
    const cTwist = cached?.twist;
    if (!hasTwist) return !cTwist && !cached?.fixedTwist;
    if (cached?.fixedTwist) return pts.every(p => Math.fround((((p.twist || 0) % 360) + 360) % 360) === cached.fixedTwist);
    if (!(cTwist instanceof Float32Array) || cTwist.length !== n) return false;
    for (let i = 0; i < n; i++) {
      const tw = pts[i]?.twist;
      const normTw = (Number.isFinite(tw) && tw !== 0) ? (((tw % 360) + 360) % 360) : 0;
      if (Math.abs(cTwist[i] - normTw) > 1e-3) return false;
    }
    return true;
  })();

  if (cached &&
      cached.count === n &&
      cached.tool === s.tool &&
      cached.color === s.color &&
      cached.size === s.size &&
      cached.opacity === opacity &&
      cached.style === style &&
      cached.smoothing === smoothing &&
      cached.smoothingAlgorithm === smoothingAlgorithm &&
      cached.curveInterpolation === curveInterpolation &&
      cached.curveTension === curveTension &&
      cached.captureScale === captureScale &&
      cached.widthScale === widthScale &&
      Boolean(cached.isShape) === isShape &&
      cached.cadGeometry === s.cadGeometry &&
      cached.cadDimOffset === cadDimOffset &&
      cached.grainSeed === s.grainSeed &&
      cached.pencilHardness === (s.tool === 'pencil' && s.pencilHardness && normalizePencilHardness(s.pencilHardness) !== DEFAULT_PENCIL_HARDNESS ? normalizePencilHardness(s.pencilHardness) : undefined) &&
      Boolean(cached.postBaked) === Boolean(s.postBaked) &&
      Boolean(cached.cumulativeOverlap) === Boolean(s.cumulativeOverlap) &&
      _sameInkParams(cached.inkParams, inkParams) &&
      sameTwist) {
    return cached;
  }

  // A metadata edit may have invalidated the snapshot. Rebuild only this stroke.
  if (deferred) {
    void s.points;
    return packStroke(s, editor);
  }

  const omitTilt = s.tool === 'marker' && s._omitTilt;
  const selective = s._pointFormat === 2 || (editor === true && s._pointFormat !== 1);
  const layout = selective && n ? chooseLayout(pts, omitTilt) : null;
  const stride = layout ? layout.stride : PACKED_STRIDE;
  const buf = new Float32Array(n * stride);
  const twistBuf = hasTwist ? new Float32Array(n) : null;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const o = i * stride;
    buf[o]     = p.x;
    buf[o + 1] = p.y;
    buf[o + 2] = p.pressure != null ? p.pressure : 0.5;
    if (stride !== 4 && !omitTilt) {
      buf[o + 3] = p.tiltX || 0;
      buf[o + 4] = p.tiltY || 0;
    }
    buf[o + (stride === 4 ? 3 : 5)] = p.speed || 0;
    if (!layout) buf[o + 6] = deviceCode(p.pointerType);
    if (twistBuf) {
      const tw = p.twist;
      twistBuf[i] = (Number.isFinite(tw) && tw !== 0) ? (((tw % 360) + 360) % 360) : 0;
    }
  }
  const packed = {
    tool: s.tool,
    color: s.color,
    size: s.size,
    opacity,
    style,
    packed: buf,
    count: n
  };
  if (layout) copyLayout(layout, packed);
  storeTwist(packed, twistBuf);
  if (smoothing !== undefined) packed.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) packed.smoothingAlgorithm = smoothingAlgorithm;
  if (curveInterpolation !== undefined) packed.curveInterpolation = curveInterpolation;
  if (curveTension !== undefined) packed.curveTension = curveTension;
  if (captureScale !== undefined) packed.captureScale = captureScale;
  if (widthScale !== undefined) packed.widthScale = widthScale;
  if (isShape) packed.isShape = true;
  if (typeof s.cadGeometry === 'boolean') packed.cadGeometry = s.cadGeometry;
  if (cadDimOffset !== undefined) packed.cadDimOffset = cadDimOffset;
  if (s.postBaked) packed.postBaked = true;
  if (s.tool === 'pencil' && isGrainSeed(s.grainSeed)) packed.grainSeed = s.grainSeed;
  if (s.tool === 'pencil' && s.pencilHardness) {
    const h = normalizePencilHardness(s.pencilHardness);
    if (h !== DEFAULT_PENCIL_HARDNESS) packed.pencilHardness = h;
  }
  if (s.cumulativeOverlap) packed.cumulativeOverlap = true;
  if (inkParams) packed.inkParams = inkParams;
  setNonEnumerable(s, '_packedCache', packed);
  return packed;
}

export function unpackStroke(rawStroke, defer = false) {
  if (!rawStroke) return rawStroke;
  const repaired = repairStrokeRecord(rawStroke);
  if (repaired.dropped || !repaired.stroke) return null;
  const s = repaired.stroke;

  // Legacy: stroke highlighter nero pre-palette colorata
  let color = s.color;
  if (s.tool === 'highlighter' && isLegacyBlackColor(color)) {
    color = HIGHLIGHTER_DEFAULT_COLOR;
  }

  // Legacy: opacity undefined
  let opacity = s.opacity;
  if (opacity == null) {
    opacity = s.tool === 'highlighter' ? HIGHLIGHTER_LEGACY_OPACITY : 1.0;
  }

  const style = s.style || 'solid';
  const inkParams = _cloneInkParamsOptional(s.inkParams);
  const smoothing = Number.isFinite(s.smoothing) ? s.smoothing : undefined;
  const smoothingAlgorithm = _normalizeStrokeSmoothingAlgo(s.smoothingAlgorithm);
  const curveInterpolation = _normalizeStrokeCurveInterpolation(s.curveInterpolation);
  const curveTension = _normalizeStrokeCurveTension(curveInterpolation, s.curveTension);
  const captureScale = (Number.isFinite(s.captureScale) && s.captureScale > 0 && s.captureScale !== 1)
    ? s.captureScale
    : undefined;
  const widthScale = (Number.isFinite(s.widthScale) && s.widthScale > 0 && s.widthScale !== 1)
    ? s.widthScale
    : undefined;

  if (!s.packed) {
    const out = { tool: s.tool, color, size: s.size, opacity, style, points: s.points };
    setNonEnumerable(out, '_pointFormat', 1);
    if (smoothing !== undefined) out.smoothing = smoothing;
    if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
    if (curveInterpolation !== undefined) out.curveInterpolation = curveInterpolation;
    if (curveTension !== undefined) out.curveTension = curveTension;
    if (captureScale !== undefined) out.captureScale = captureScale;
    if (widthScale !== undefined) out.widthScale = widthScale;
    if (s.isShape) out.isShape = true;
    if (typeof s.cadGeometry === 'boolean') out.cadGeometry = s.cadGeometry;
    if (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) out.cadDimOffset = s.cadDimOffset;
    if (s.postBaked) out.postBaked = true;
    if (s.tool === 'pencil' && isGrainSeed(s.grainSeed)) out.grainSeed = s.grainSeed;
    if (s.tool === 'pencil' && s.pencilHardness) {
      const h = normalizePencilHardness(s.pencilHardness);
      if (h !== DEFAULT_PENCIL_HARDNESS) out.pencilHardness = h;
    }
    if (s.cumulativeOverlap) out.cumulativeOverlap = true;
    if (inkParams) out.inkParams = inkParams;
    return out;
  }

  const buf = s.packed;
  const maxFromBuf = buf ? ((buf.length / pointStride(s)) | 0) : 0;
  const n = (Number.isFinite(s.count) && s.count >= 0)
    ? Math.min(s.count | 0, maxFromBuf)
    : maxFromBuf;
  const twistBuf = (s.twist instanceof Float32Array && s.twist.length >= n)
    ? s.twist
    : null;
  const out = { tool: s.tool, color, size: s.size, opacity, style };
  if (smoothing !== undefined) out.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) out.smoothingAlgorithm = smoothingAlgorithm;
  if (curveInterpolation !== undefined) out.curveInterpolation = curveInterpolation;
  if (curveTension !== undefined) out.curveTension = curveTension;
  if (captureScale !== undefined) out.captureScale = captureScale;
  if (widthScale !== undefined) out.widthScale = widthScale;
  if (s.postBaked) out.postBaked = true;
  if (s.tool === 'pencil' && isGrainSeed(s.grainSeed)) out.grainSeed = s.grainSeed;
  if (s.tool === 'pencil' && s.pencilHardness) {
    const h = normalizePencilHardness(s.pencilHardness);
    if (h !== DEFAULT_PENCIL_HARDNESS) out.pencilHardness = h;
  }
  if (s.cumulativeOverlap) out.cumulativeOverlap = true;
  if (s.isShape) out.isShape = true;
  if (typeof s.cadGeometry === 'boolean') out.cadGeometry = s.cadGeometry;
  if (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) out.cadDimOffset = s.cadDimOffset;
  if (inkParams) out.inkParams = inkParams;
  const packedRef = {
    tool: s.tool,
    color,
    size: s.size,
    opacity,
    style,
    packed: buf,
    count: n
  };
  copyLayout(s, packedRef);
  setNonEnumerable(out, '_pointFormat', s.pointFormat || 1);
  if (twistBuf) packedRef.twist = twistBuf;
  if (smoothing !== undefined) packedRef.smoothing = smoothing;
  if (smoothingAlgorithm !== undefined) packedRef.smoothingAlgorithm = smoothingAlgorithm;
  if (curveInterpolation !== undefined) packedRef.curveInterpolation = curveInterpolation;
  if (curveTension !== undefined) packedRef.curveTension = curveTension;
  if (captureScale !== undefined) packedRef.captureScale = captureScale;
  if (widthScale !== undefined) packedRef.widthScale = widthScale;
  if (s.postBaked) packedRef.postBaked = true;
  if (s.tool === 'pencil' && isGrainSeed(s.grainSeed)) packedRef.grainSeed = s.grainSeed;
  if (s.tool === 'pencil' && s.pencilHardness) {
    const h = normalizePencilHardness(s.pencilHardness);
    if (h !== DEFAULT_PENCIL_HARDNESS) packedRef.pencilHardness = h;
  }
  if (s.cumulativeOverlap) packedRef.cumulativeOverlap = true;
  if (s.isShape) packedRef.isShape = true;
  if (typeof s.cadGeometry === 'boolean') packedRef.cadGeometry = s.cadGeometry;
  if (Number.isFinite(s.cadDimOffset) && s.cadDimOffset !== 0) packedRef.cadDimOffset = s.cadDimOffset;
  if (inkParams) packedRef.inkParams = inkParams;
  setNonEnumerable(out, '_packedCache', packedRef);
  if (defer === true) deferPoints(out, packedRef);
  else out.points = decodePoints(packedRef);
  return out;
}

export function packStrokes(strokes) {
  if (!Array.isArray(strokes)) return [];
  const n = strokes.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = packStroke(strokes[i]);
  return out;
}

// Only editor pages need the transparent accessor. Exports and callers that
// explicitly request unpacked data keep the ordinary array representation.
export function unpackEditorStrokes(strokes) {
  return unpackStrokes(strokes, true);
}

export function unpackStrokes(strokes, defer = false) {
  if (!Array.isArray(strokes)) return [];
  const n = strokes.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const unpacked = unpackStroke(strokes[i], defer === true);
    if (unpacked) out.push(unpacked);
  }
  return out;
}
// Manual conversion is deliberately stricter than normal repair. Never
// silently discard samples or replace a missing channel in an optimized copy.
export function optimizeStrokeCopy(raw) {
  const { stroke, changed, dropped } = repairStrokeRecord(raw);
  if (!stroke || dropped || changed ||
      (stroke.packed && (stroke.packed.length !== stroke.count * pointStride(stroke) ||
       (stroke.twist && stroke.twist.length !== stroke.count)))) {
    throw new Error('Apri il quaderno per verificare i tratti prima della conversione.');
  }
  if (stroke.pointFormat === 2) return raw;
  const source = stroke.packed ? stroke : packStroke(stroke);
  const result = compactLegacy(source);
  if (result === source) return raw;
  const restored = copyChannels(result, new Float32Array(source.packed.length));
  if (restored.some((v, i) => v !== source.packed[i]) ||
      source.twist?.some((v, i) => v !== (result.twist?.[i] ?? result.fixedTwist ?? 0))) {
    throw new Error('Verifica dei tratti non riuscita.');
  }
  repairStrokeRecord(result);
  return result;
}
