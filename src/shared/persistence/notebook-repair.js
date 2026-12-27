/**
 * @module shared/persistence/notebook-repair
 *
 * Riparazione automatica sicura di tratti, caselle di testo e metadati
 * di un quaderno al caricamento da IndexedDB o da sync/backup.
 *
 * Progettato per il percorso veloce a zero allocazioni sui dati sani:
 * verifica i buffer packed `Float32Array` in-place e ricostruisce/ripulisce
 * solo gli elementi effettivamente corrotti (`NaN`, `Infinity`, lunghezze
 * incoerenti, tipi invalidi, coordinate fuori scala).
 */

import { validateLayout } from './point-format.js';
import { clamp, isLegacyBlackColor } from '../core/helpers.js';
import { normalizeTextBoxes } from '../../notebook/tools/text-helpers.js';
import { DEFAULT_PENCIL_HARDNESS, normalizePencilHardness } from '../core/stylus-data.js';

export const PACKED_STRIDE = 7;
export const MAX_VALID_COORD = 50_000;
export const MAX_POINTS_PER_STROKE = 200_000;
export const VALID_INK_TOOLS = new Set(['pen', 'pencil', 'marker', 'highlighter']);
export const VALID_STROKE_STYLES = new Set(['solid', 'dashed', 'dashed-large', 'dotted', 'dash-dot']);

const HIGHLIGHTER_DEFAULT_COLOR = '#FFEB3B';
const HIGHLIGHTER_LEGACY_OPACITY = 0.4;

export function isValidPageCoord(v) {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_VALID_COORD;
}

function _coerceFloat32Buffer(rawPacked) {
  if (!rawPacked) return { buf: null, coerced: false };
  if (rawPacked instanceof Float32Array) {
    return { buf: rawPacked, coerced: false };
  }
  if (ArrayBuffer.isView(rawPacked) && !(rawPacked instanceof DataView)) {
    const len = rawPacked.length;
    if (!Number.isFinite(len) || len <= 0 || len > MAX_POINTS_PER_STROKE * PACKED_STRIDE) {
      return { buf: null, coerced: true };
    }
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = Number(rawPacked[i]);
    }
    return { buf: out, coerced: true };
  }
  if (Array.isArray(rawPacked)) {
    const len = rawPacked.length;
    if (len <= 0 || len > MAX_POINTS_PER_STROKE * PACKED_STRIDE) {
      return { buf: null, coerced: true };
    }
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = Number(rawPacked[i]);
    }
    return { buf: out, coerced: true };
  }
  if (typeof rawPacked === 'object') {
    // Supporta oggetti array-like `{ "0": ..., "1": ... }` se un clone IDB/JSON ha perso il tipo TypedArray
    const keys = Object.keys(rawPacked);
    if (keys.length >= PACKED_STRIDE && keys.length <= MAX_POINTS_PER_STROKE * PACKED_STRIDE) {
      let maxIdx = -1;
      for (let i = 0; i < keys.length; i++) {
        const k = Number(keys[i]);
        if (!Number.isInteger(k) || k < 0) {
          maxIdx = -1;
          break;
        }
        if (k > maxIdx) maxIdx = k;
      }
      const len = maxIdx + 1;
      if (len >= PACKED_STRIDE && len === keys.length) {
        const out = new Float32Array(len);
        for (let i = 0; i < len; i++) {
          out[i] = Number(rawPacked[i]);
        }
        return { buf: out, coerced: true };
      }
    }
  }
  return { buf: null, coerced: true };
}

function _sanitizeScalarMeta(stroke) {
  let changed = false;

  const tool = VALID_INK_TOOLS.has(stroke.tool) ? stroke.tool : 'pen';
  if (tool !== stroke.tool) changed = true;

  let color = typeof stroke.color === 'string' && stroke.color.trim() ? stroke.color : '#000000';
  if (tool === 'highlighter' && isLegacyBlackColor(color)) {
    color = HIGHLIGHTER_DEFAULT_COLOR;
  }
  if (color !== stroke.color) changed = true;

  const size = (typeof stroke.size === 'number' && Number.isFinite(stroke.size) && stroke.size > 0)
    ? clamp(stroke.size, 0.2, 200)
    : 3;
  if (size !== stroke.size) changed = true;

  let opacity;
  if (stroke.opacity == null) {
    opacity = tool === 'highlighter' ? HIGHLIGHTER_LEGACY_OPACITY : 1.0;
    changed = true;
  } else if (typeof stroke.opacity === 'number' && Number.isFinite(stroke.opacity)) {
    opacity = clamp(stroke.opacity, 0.05, 1.0);
    if (opacity !== stroke.opacity) changed = true;
  } else {
    opacity = tool === 'highlighter' ? HIGHLIGHTER_LEGACY_OPACITY : 1.0;
    changed = true;
  }

  const style = VALID_STROKE_STYLES.has(stroke.style) ? stroke.style : 'solid';
  if (style !== stroke.style && stroke.style !== undefined) changed = true;

  const smoothing = (typeof stroke.smoothing === 'number' && Number.isFinite(stroke.smoothing))
    ? clamp(stroke.smoothing, 0, 1)
    : undefined;
  if (stroke.smoothing !== undefined && smoothing !== stroke.smoothing) changed = true;

  const captureScale = (typeof stroke.captureScale === 'number' && Number.isFinite(stroke.captureScale) && stroke.captureScale > 0)
    ? clamp(stroke.captureScale, 0.05, 20)
    : undefined;
  if (stroke.captureScale !== undefined && captureScale !== stroke.captureScale) changed = true;

  const widthScale = (typeof stroke.widthScale === 'number' && Number.isFinite(stroke.widthScale) && stroke.widthScale > 0)
    ? clamp(stroke.widthScale, 0.05, 20)
    : undefined;
  if (stroke.widthScale !== undefined && widthScale !== stroke.widthScale) changed = true;

  let inkParams = stroke.inkParams;
  if (inkParams != null) {
    if (
      typeof inkParams !== 'object' ||
      !Number.isFinite(inkParams.lightMul) ||
      !Number.isFinite(inkParams.heavyMul) ||
      !Number.isFinite(inkParams.curve)
    ) {
      inkParams = undefined;
      changed = true;
    }
  }

  return {
    changed,
    tool,
    color,
    size,
    opacity,
    style,
    smoothing,
    captureScale,
    widthScale,
    inkParams
  };
}

function _isPackedScalarFinite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Valida e ripara un singolo stroke (packed o unpacked).
 * Restituisce `{ stroke, changed, dropped }`.
 * Sul percorso sano non alloca nuovi oggetti né copia il `Float32Array`.
 */
export function repairStrokeRecord(stroke) {
  if (!stroke || typeof stroke !== 'object') {
    return { stroke: null, changed: true, dropped: true };
  }

  const meta = _sanitizeScalarMeta(stroke);
  if (stroke.pointFormat != null) {
    validateLayout(stroke, MAX_POINTS_PER_STROKE, MAX_VALID_COORD);
    if (!meta.changed) return { stroke, changed: false, dropped: false };
    const { changed: _changed, ...fields } = meta;
    return { stroke: { ...stroke, ...fields }, changed: true, dropped: false };
  }

  if (stroke.packed !== undefined && stroke.packed !== null) {
    const { buf, coerced } = _coerceFloat32Buffer(stroke.packed);
    if (!buf || buf.length < PACKED_STRIDE) {
      if (Array.isArray(stroke.points) && stroke.points.length > 0) {
        // Fallback ai punti legacy se presenti
        const fallback = repairStrokeRecord({ ...stroke, packed: undefined });
        return { ...fallback, changed: true };
      }
      return { stroke: null, changed: true, dropped: true };
    }

    const maxFromBuf = Math.floor(buf.length / PACKED_STRIDE);
    const hasValidCount = typeof stroke.count === 'number' &&
      Number.isFinite(stroke.count) &&
      stroke.count >= 0 &&
      Math.floor(stroke.count) === stroke.count;
    const rawCount = hasValidCount
      ? Math.min(stroke.count, maxFromBuf, MAX_POINTS_PER_STROKE)
      : Math.min(maxFromBuf, MAX_POINTS_PER_STROKE);

    if (rawCount <= 0) {
      if (Array.isArray(stroke.points) && stroke.points.length > 0) {
        const fallback = repairStrokeRecord({ ...stroke, packed: undefined });
        return { ...fallback, changed: true };
      }
      return { stroke: null, changed: true, dropped: true };
    }

    let needsDataRewrite = coerced || stroke.count !== rawCount;
    let validCount = 0;

    for (let i = 0; i < rawCount; i++) {
      const o = i * PACKED_STRIDE;
      const x = buf[o];
      const y = buf[o + 1];
      if (!isValidPageCoord(x) || !isValidPageCoord(y)) {
        needsDataRewrite = true;
        continue;
      }
      validCount++;
      const p = buf[o + 2];
      const tx = buf[o + 3];
      const ty = buf[o + 4];
      const sp = buf[o + 5];
      const pt = buf[o + 6];
      if (
        !_isPackedScalarFinite(p) || p < 0 || p > 1 ||
        !_isPackedScalarFinite(tx) || tx < -90 || tx > 90 ||
        !_isPackedScalarFinite(ty) || ty < -90 || ty > 90 ||
        !_isPackedScalarFinite(sp) || sp < 0 || sp > 50_000 ||
        !_isPackedScalarFinite(pt) || pt < 0 || pt > 3 || Math.floor(pt) !== pt
      ) {
        needsDataRewrite = true;
      }
    }

    if (validCount <= 0) {
      return { stroke: null, changed: true, dropped: true };
    }

    if (!meta.changed && !needsDataRewrite) {
      return { stroke, changed: false, dropped: false };
    }

    let nextBuf = buf;
    if (needsDataRewrite) {
      nextBuf = new Float32Array(validCount * PACKED_STRIDE);
      let dst = 0;
      for (let i = 0; i < rawCount; i++) {
        const o = i * PACKED_STRIDE;
        const x = buf[o];
        const y = buf[o + 1];
        if (!isValidPageCoord(x) || !isValidPageCoord(y)) continue;

        const p = buf[o + 2];
        const tx = buf[o + 3];
        const ty = buf[o + 4];
        const sp = buf[o + 5];
        const pt = buf[o + 6];

        nextBuf[dst] = x;
        nextBuf[dst + 1] = y;
        nextBuf[dst + 2] = _isPackedScalarFinite(p) ? clamp(p, 0, 1) : 0.5;
        nextBuf[dst + 3] = _isPackedScalarFinite(tx) ? clamp(tx, -90, 90) : 0;
        nextBuf[dst + 4] = _isPackedScalarFinite(ty) ? clamp(ty, -90, 90) : 0;
        nextBuf[dst + 5] = _isPackedScalarFinite(sp) ? clamp(sp, 0, 50_000) : 0;
        nextBuf[dst + 6] = (_isPackedScalarFinite(pt) && pt >= 0 && pt <= 3) ? Math.floor(pt) : 0;
        dst += PACKED_STRIDE;
      }
    }

    const out = {
      tool: meta.tool,
      color: meta.color,
      size: meta.size,
      opacity: meta.opacity,
      style: meta.style,
      packed: nextBuf,
      count: validCount
    };
    if (meta.smoothing !== undefined) out.smoothing = meta.smoothing;
    if (stroke.smoothingAlgorithm !== undefined) out.smoothingAlgorithm = stroke.smoothingAlgorithm;
    if (stroke.curveInterpolation !== undefined) out.curveInterpolation = stroke.curveInterpolation;
    if (stroke.curveTension !== undefined) out.curveTension = stroke.curveTension;
    if (meta.captureScale !== undefined && meta.captureScale !== 1) out.captureScale = meta.captureScale;
    if (meta.widthScale !== undefined && meta.widthScale !== 1) out.widthScale = meta.widthScale;
    if (stroke.isShape) out.isShape = true;
    if (typeof stroke.cadGeometry === 'boolean') out.cadGeometry = stroke.cadGeometry;
    if (Number.isFinite(stroke.cadDimOffset) && stroke.cadDimOffset !== 0) out.cadDimOffset = stroke.cadDimOffset;
    if (stroke.postBaked) out.postBaked = true;
    if (stroke.tool === 'pencil' && Number.isInteger(stroke.grainSeed)) out.grainSeed = stroke.grainSeed >>> 0;
    if (stroke.tool === 'pencil' && stroke.pencilHardness) {
      const h = normalizePencilHardness(stroke.pencilHardness);
      if (h !== DEFAULT_PENCIL_HARDNESS) out.pencilHardness = h;
    }
    if (stroke.cumulativeOverlap) out.cumulativeOverlap = true;
    if (meta.inkParams) out.inkParams = meta.inkParams;
    if (stroke.twist instanceof Float32Array && stroke.twist.length >= rawCount) {
      if (!needsDataRewrite) {
        let twistValid = stroke.twist.length === validCount;
        if (twistValid) {
          for (let i = 0; i < validCount; i++) {
            const tw = stroke.twist[i];
            if (!Number.isFinite(tw)) { twistValid = false; break; }
          }
        }
        if (twistValid) {
          out.twist = stroke.twist;
        } else {
          const nextTwist = new Float32Array(validCount);
          let hasAnyTwist = false;
          for (let i = 0; i < validCount; i++) {
            const tw = stroke.twist[i];
            if (Number.isFinite(tw) && tw !== 0) {
              nextTwist[i] = ((tw % 360) + 360) % 360;
              hasAnyTwist = true;
            }
          }
          if (hasAnyTwist) out.twist = nextTwist;
        }
      } else {
        const nextTwist = new Float32Array(validCount);
        let dstTw = 0;
        let hasAnyTwist = false;
        for (let i = 0; i < rawCount; i++) {
          const o = i * PACKED_STRIDE;
          if (!isValidPageCoord(buf[o]) || !isValidPageCoord(buf[o + 1])) continue;
          const tw = stroke.twist[i];
          if (Number.isFinite(tw) && tw !== 0) {
            nextTwist[dstTw] = ((tw % 360) + 360) % 360;
            hasAnyTwist = true;
          }
          dstTw++;
        }
        if (hasAnyTwist) out.twist = nextTwist;
      }
    }
    return { stroke: out, changed: true, dropped: false };
  }

  // Percorso unpacked (`stroke.points`)
  const pts = stroke.points;
  if (!Array.isArray(pts) || pts.length === 0) {
    return { stroke: null, changed: true, dropped: true };
  }

  const scanLen = Math.min(pts.length, MAX_POINTS_PER_STROKE);
  let ptsNeedRewrite = pts.length > MAX_POINTS_PER_STROKE;
  let validPtCount = 0;

  for (let i = 0; i < scanLen; i++) {
    const pt = pts[i];
    if (!pt || typeof pt !== 'object' || !isValidPageCoord(pt.x) || !isValidPageCoord(pt.y)) {
      ptsNeedRewrite = true;
      continue;
    }
    validPtCount++;
    if (
      (pt.pressure != null && (!Number.isFinite(pt.pressure) || pt.pressure < 0 || pt.pressure > 1)) ||
      (pt.tiltX != null && (!Number.isFinite(pt.tiltX) || pt.tiltX < -90 || pt.tiltX > 90)) ||
      (pt.tiltY != null && (!Number.isFinite(pt.tiltY) || pt.tiltY < -90 || pt.tiltY > 90)) ||
      (pt.speed != null && (!Number.isFinite(pt.speed) || pt.speed < 0 || pt.speed > 50_000))
    ) {
      ptsNeedRewrite = true;
    }
  }

  if (validPtCount <= 0) {
    return { stroke: null, changed: true, dropped: true };
  }

  if (!meta.changed && !ptsNeedRewrite) {
    return { stroke, changed: false, dropped: false };
  }

  let nextPts = pts;
  if (ptsNeedRewrite) {
    nextPts = [];
    for (let i = 0; i < scanLen; i++) {
      const pt = pts[i];
      if (!pt || typeof pt !== 'object' || !isValidPageCoord(pt.x) || !isValidPageCoord(pt.y)) {
        continue;
      }
      const nextPt = {
        x: pt.x,
        y: pt.y,
        pressure: (typeof pt.pressure === 'number' && Number.isFinite(pt.pressure))
          ? clamp(pt.pressure, 0, 1)
          : 0.5,
        tiltX: (typeof pt.tiltX === 'number' && Number.isFinite(pt.tiltX))
          ? clamp(pt.tiltX, -90, 90)
          : 0,
        tiltY: (typeof pt.tiltY === 'number' && Number.isFinite(pt.tiltY))
          ? clamp(pt.tiltY, -90, 90)
          : 0,
        speed: (typeof pt.speed === 'number' && Number.isFinite(pt.speed))
          ? clamp(pt.speed, 0, 50_000)
          : 0,
        pointerType: (pt.pointerType === 'touch' || pt.pointerType === 'mouse' || pt.pointerType === 'eraser')
          ? pt.pointerType
          : 'pen'
      };
      if (typeof pt.timeStamp === 'number' && Number.isFinite(pt.timeStamp) && pt.timeStamp >= 0) {
        nextPt.timeStamp = pt.timeStamp;
      }
      if (typeof pt.twist === 'number' && Number.isFinite(pt.twist) && pt.twist !== 0) {
        nextPt.twist = ((pt.twist % 360) + 360) % 360;
      }
      nextPts.push(nextPt);
    }
  }

  const out = {
    ...stroke,
    tool: meta.tool,
    color: meta.color,
    size: meta.size,
    opacity: meta.opacity,
    style: meta.style,
    points: nextPts
  };
  if (meta.smoothing !== undefined) out.smoothing = meta.smoothing;
  else delete out.smoothing;
  if (meta.captureScale !== undefined && meta.captureScale !== 1) out.captureScale = meta.captureScale;
  else delete out.captureScale;
  if (meta.widthScale !== undefined && meta.widthScale !== 1) out.widthScale = meta.widthScale;
  else delete out.widthScale;
  if (meta.inkParams) out.inkParams = meta.inkParams;
  else delete out.inkParams;

  return { stroke: out, changed: true, dropped: false };
}

function _textBoxesNeedRepair(rawList, normalized) {
  if (!Array.isArray(rawList)) return true;
  if (rawList.length !== normalized.length) return true;
  for (let i = 0; i < rawList.length; i++) {
    const r = rawList[i];
    const n = normalized[i];
    if (!r || typeof r !== 'object') return true;
    if (
      r.id !== n.id ||
      r.x !== n.x ||
      r.y !== n.y ||
      r.width !== n.width ||
      r.height !== n.height ||
      r.fontSize !== n.fontSize ||
      r.angle !== n.angle
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Ripara una singola pagina di un quaderno caricato, preservando i tratti
 * packed sani senza espanderli inutilmente in memoria.
 */
export function repairPageRecord(pageData) {
  if (!pageData || typeof pageData !== 'object') {
    return {
      pageChanged: true,
      repairedStrokes: 0,
      removedCorruptStrokes: 0,
      repairedTextBoxes: 0
    };
  }

  let pageChanged = false;
  let repairedStrokes = 0;
  let removedCorruptStrokes = 0;
  let repairedTextBoxes = 0;

  if (!Array.isArray(pageData.strokes)) {
    pageData.strokes = [];
    pageChanged = true;
  } else if (pageData.strokes.length > 0) {
    const rawStrokes = pageData.strokes;
    let strokesChanged = false;
    const cleanStrokes = [];

    for (let i = 0; i < rawStrokes.length; i++) {
      const res = repairStrokeRecord(rawStrokes[i]);
      if (res.dropped) {
        removedCorruptStrokes++;
        strokesChanged = true;
        continue;
      }
      if (res.changed) {
        repairedStrokes++;
        strokesChanged = true;
      }
      cleanStrokes.push(res.stroke);
    }

    if (strokesChanged) {
      pageData.strokes = cleanStrokes;
      pageChanged = true;
    }
  }

  const rawBoxes = pageData.textBoxes;
  const cleanBoxes = normalizeTextBoxes(rawBoxes);
  if (_textBoxesNeedRepair(rawBoxes, cleanBoxes)) {
    const rawLen = Array.isArray(rawBoxes) ? rawBoxes.length : 0;
    repairedTextBoxes = Math.max(1, Math.abs(rawLen - cleanBoxes.length), cleanBoxes.length);
    pageData.textBoxes = cleanBoxes;
    pageChanged = true;
  }

  return {
    pageChanged,
    repairedStrokes,
    removedCorruptStrokes,
    repairedTextBoxes
  };
}

/**
 * Esegue una scansione sicura e riparazione automatica dell'intero quaderno
 * caricato da IndexedDB prima della creazione del DOM / rendering.
 *
 * @param {object} nb
 * @returns {{
 *   repaired: boolean,
 *   dataRepaired: boolean,
 *   metadataRepaired: boolean,
 *   orderRepaired: boolean,
 *   repairedPageIds: string[],
 *   repairedStrokes: number,
 *   removedCorruptStrokes: number,
 *   repairedTextBoxes: number
 * }}
 */
export function repairLoadedNotebook(nb) {
  const summary = {
    repaired: false,
    dataRepaired: false,
    metadataRepaired: false,
    orderRepaired: false,
    repairedPageIds: [],
    repairedStrokes: 0,
    removedCorruptStrokes: 0,
    repairedTextBoxes: 0
  };

  if (!nb || typeof nb !== 'object') return summary;

  if (!Array.isArray(nb.pages)) {
    nb.pages = [];
    summary.metadataRepaired = true;
    summary.orderRepaired = true;
  } else if (nb.pages.some((p) => !p || typeof p !== 'object')) {
    nb.pages = nb.pages.filter((p) => p && typeof p === 'object');
    for (let i = 0; i < nb.pages.length; i++) {
      nb.pages[i].pageIndex = i;
    }
    summary.orderRepaired = true;
  }

  for (let i = 0; i < nb.pages.length; i++) {
    const page = nb.pages[i];
    const res = repairPageRecord(page);
    if (res.pageChanged) {
      summary.dataRepaired = true;
      if (typeof page.pageId === 'string' && page.pageId) {
        summary.repairedPageIds.push(page.pageId);
      }
      summary.repairedStrokes += res.repairedStrokes;
      summary.removedCorruptStrokes += res.removedCorruptStrokes;
      summary.repairedTextBoxes += res.repairedTextBoxes;
    }
  }

  const pageCount = nb.pages.length;
  if (pageCount > 0) {
    const rawLast = nb.lastPageIndex;
    const clampedLast = (typeof rawLast === 'number' && Number.isFinite(rawLast))
      ? Math.max(0, Math.min(pageCount - 1, Math.floor(rawLast)))
      : 0;
    if (rawLast !== undefined && rawLast !== clampedLast) {
      nb.lastPageIndex = clampedLast;
      summary.metadataRepaired = true;
    } else if (rawLast === undefined) {
      nb.lastPageIndex = 0;
    }
  } else if (nb.lastPageIndex !== 0) {
    nb.lastPageIndex = 0;
    summary.metadataRepaired = true;
  }

  if (typeof nb.pageCount !== 'number' || !Number.isFinite(nb.pageCount) || nb.pageCount !== pageCount) {
    nb.pageCount = pageCount;
    summary.metadataRepaired = true;
  }

  summary.repaired = summary.dataRepaired || summary.metadataRepaired || summary.orderRepaired;
  return summary;
}
