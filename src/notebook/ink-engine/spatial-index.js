/**
 * @module notebook/ink-engine/spatial-index
 *
 * Indice spaziale uniforme leggero per pagina A4 (794×1123):
 * griglia a celle 64×64px (13×18 = 234 celle) memorizzata non-enumerabile su `pageData._spatialIndex`.
 * Evita scansioni lineari O(N) su pagine dense durante tiling, gomma, scribble, lazo e dirty-rect check.
 */

import { getRawStrokeBBox, bboxesOverlap, setNonEnumerable } from '../render/stroke-geometry.js';
import { PAGE_WIDTH, PAGE_HEIGHT, getStrokeBaseSize } from '../render/canvas-helpers.js';

export const SPATIAL_CELL_SIZE = 64;
export const SPATIAL_COLS = Math.ceil(PAGE_WIDTH / SPATIAL_CELL_SIZE);
export const SPATIAL_ROWS = Math.ceil(PAGE_HEIGHT / SPATIAL_CELL_SIZE);
export const SPATIAL_CELL_COUNT = SPATIAL_COLS * SPATIAL_ROWS;

function _normalizeQueryBounds(rect) {
  if (!rect) {
    return { minX: 0, minY: 0, maxX: PAGE_WIDTH, maxY: PAGE_HEIGHT };
  }
  const minX = rect.minX != null ? rect.minX : (rect.x != null ? rect.x : 0);
  const minY = rect.minY != null ? rect.minY : (rect.y != null ? rect.y : 0);
  const maxX = rect.maxX != null
    ? rect.maxX
    : (minX + (rect.w != null ? rect.w : (rect.width != null ? rect.width : PAGE_WIDTH)));
  const maxY = rect.maxY != null
    ? rect.maxY
    : (minY + (rect.h != null ? rect.h : (rect.height != null ? rect.height : PAGE_HEIGHT)));
  return { minX, minY, maxX, maxY };
}

export function invalidateSpatialIndex(pageData) {
  if (!pageData || typeof pageData !== 'object') return;
  if (pageData._spatialIndex !== undefined && pageData._spatialIndex !== null) {
    setNonEnumerable(pageData, '_spatialIndex', null);
  }
}

function addToCells(cells, stroke, sIdx) {
  const raw = getRawStrokeBBox(stroke);
  if (!raw) return;
  const c0 = Math.max(0, Math.min(SPATIAL_COLS - 1, Math.floor(raw.minX / SPATIAL_CELL_SIZE)));
  const c1 = Math.max(0, Math.min(SPATIAL_COLS - 1, Math.floor(raw.maxX / SPATIAL_CELL_SIZE)));
  const r0 = Math.max(0, Math.min(SPATIAL_ROWS - 1, Math.floor(raw.minY / SPATIAL_CELL_SIZE)));
  const r1 = Math.max(0, Math.min(SPATIAL_ROWS - 1, Math.floor(raw.maxY / SPATIAL_CELL_SIZE)));
  for (let r = r0; r <= r1; r++) {
    const rowOffset = r * SPATIAL_COLS;
    for (let c = c0; c <= c1; c++) {
      cells[rowOffset + c].push(sIdx);
    }
  }
}

// Only call immediately after a known append. Length alone cannot distinguish
// an append from an arbitrary edit, so ensureSpatialIndex still rebuilds on
// untracked changes. A cold page does not allocate an index just for a push.
export function indexAppendedStroke(pageData) {
  const index = pageData._spatialIndex;
  const strokes = pageData.strokes;
  if (!index || index.strokesRef !== strokes || index.strokesLen + 1 !== strokes.length) return;
  if (index.visitMarks.length < strokes.length) {
    index.visitMarks = new Uint32Array(strokes.length + 64);
    index.visitId = 0;
  }
  addToCells(index.cells, strokes[index.strokesLen], index.strokesLen);
  index.strokesLen++;
}

// The eraser replaces whole strokes or splits them into new fragments. Keep
// untouched cell memberships and remap their positions once per input batch.
export function applyStrokeReplacements(pageData, replacements) {
  if (!replacements.size) return;
  const index = ensureSpatialIndex(pageData);
  const strokes = index.strokesRef;
  const next = [];
  const added = [];
  // No query can interleave with this synchronous edit. Reuse the marks as
  // an old -> new index map, reserving zero for removed strokes.
  const map = index.visitMarks;
  for (let i = 0; i < strokes.length; i++) {
    const parts = replacements.get(i);
    if (!parts) {
      next.push(strokes[i]);
      map[i] = next.length;
    } else {
      map[i] = 0;
      for (const part of parts) {
        added.push(next.length);
        next.push(part);
      }
    }
  }
  for (const bucket of index.cells) {
    let dst = 0;
    for (let i = 0; i < bucket.length; i++) {
      const pos = map[bucket[i]];
      if (pos) bucket[dst++] = pos - 1;
    }
    bucket.length = dst;
  }
  for (const i of added) addToCells(index.cells, next[i], i);
  strokes.length = next.length;
  for (let i = 0; i < next.length; i++) strokes[i] = next[i];
  index.strokesLen = next.length;
  if (map.length < next.length) index.visitMarks = new Uint32Array(next.length + 32);
  else map.fill(0);
  index.visitId = 0;
}

export function ensureSpatialIndex(pageData) {
  if (!pageData || typeof pageData !== 'object') return null;
  const strokes = Array.isArray(pageData.strokes) ? pageData.strokes : null;
  const strokesLen = strokes ? strokes.length : 0;

  let index = pageData._spatialIndex;
  if (index && index.strokesRef === strokes && index.strokesLen === strokesLen) {
    return index;
  }

  const cells = index && Array.isArray(index.cells) && index.cells.length === SPATIAL_CELL_COUNT
    ? index.cells
    : new Array(SPATIAL_CELL_COUNT);

  for (let i = 0; i < SPATIAL_CELL_COUNT; i++) {
    if (Array.isArray(cells[i])) {
      cells[i].length = 0;
    } else {
      cells[i] = [];
    }
  }

  if (strokes && strokesLen > 0) {
    for (let sIdx = 0; sIdx < strokesLen; sIdx++) {
      const stroke = strokes[sIdx];
      addToCells(cells, stroke, sIdx);
    }
  }

  let visitMarks = index && index.visitMarks instanceof Uint32Array ? index.visitMarks : null;
  if (!visitMarks || visitMarks.length < strokesLen) {
    visitMarks = new Uint32Array(Math.max(32, strokesLen));
  } else {
    visitMarks.fill(0);
  }

  if (!index) {
    index = {
      cols: SPATIAL_COLS,
      rows: SPATIAL_ROWS,
      cellSize: SPATIAL_CELL_SIZE,
      cells,
      strokesRef: strokes,
      strokesLen,
      visitMarks,
      visitId: 0
    };
    setNonEnumerable(pageData, '_spatialIndex', index);
  } else {
    index.cells = cells;
    index.strokesRef = strokes;
    index.strokesLen = strokesLen;
    index.visitMarks = visitMarks;
    index.visitId = 0;
  }

  return index;
}

/**
 * Restituisce gli indici univoci (ordinati in ordine di disegno pagina) dei tratti
 * presenti nelle celle che intersecano `rect` espanso di `pad`.
 */
export function querySpatialIndicesForRect(pageData, rect, pad = 28) {
  const index = ensureSpatialIndex(pageData);
  if (!index || !index.strokesRef || index.strokesLen === 0) return [];

  const norm = _normalizeQueryBounds(rect);
  const safePad = Number.isFinite(pad) && pad > 0 ? pad : 0;
  const minX = norm.minX - safePad;
  const minY = norm.minY - safePad;
  const maxX = norm.maxX + safePad;
  const maxY = norm.maxY + safePad;

  if (maxX < 0 || minX > PAGE_WIDTH || maxY < 0 || minY > PAGE_HEIGHT) {
    return [];
  }

  const c0 = Math.max(0, Math.min(SPATIAL_COLS - 1, Math.floor(minX / SPATIAL_CELL_SIZE)));
  const c1 = Math.max(0, Math.min(SPATIAL_COLS - 1, Math.floor(maxX / SPATIAL_CELL_SIZE)));
  const r0 = Math.max(0, Math.min(SPATIAL_ROWS - 1, Math.floor(minY / SPATIAL_CELL_SIZE)));
  const r1 = Math.max(0, Math.min(SPATIAL_ROWS - 1, Math.floor(maxY / SPATIAL_CELL_SIZE)));

  if (index.visitId >= 0xfffffffe) {
    index.visitMarks.fill(0);
    index.visitId = 0;
  }
  const visitId = ++index.visitId;
  const marks = index.visitMarks;
  const cells = index.cells;
  const out = [];

  for (let r = r0; r <= r1; r++) {
    const rowOffset = r * SPATIAL_COLS;
    for (let c = c0; c <= c1; c++) {
      const bucket = cells[rowOffset + c];
      for (let i = 0; i < bucket.length; i++) {
        const sIdx = bucket[i];
        if (marks[sIdx] !== visitId) {
          marks[sIdx] = visitId;
          out.push(sIdx);
        }
      }
    }
  }

  if (out.length > 1) {
    out.sort((a, b) => a - b);
  }
  return out;
}

/**
 * Verifica in O(K) locale se `dirtyRect` interseca altri tratti della pagina diversi da `targetStroke`.
 */
export function doesDirtyRectOverlapOtherStrokes(pageData, targetStroke, dirtyRect) {
  if (!pageData || !dirtyRect || !Array.isArray(pageData.strokes) || pageData.strokes.length === 0) {
    return false;
  }
  const indices = querySpatialIndicesForRect(pageData, dirtyRect, 48);
  const strokes = pageData.strokes;
  for (let i = 0; i < indices.length; i++) {
    const s = strokes[indices[i]];
    if (!s || s === targetStroke) continue;
    const raw = getRawStrokeBBox(s);
    if (!raw) continue;
    const baseSize = getStrokeBaseSize(s);
    const pad = s.tool === 'highlighter'
      ? Math.max(24, baseSize * 2.5 + 10)
      : Math.max(20, baseSize * 2 + 12);
    if (bboxesOverlap(raw, dirtyRect, pad)) return true;
  }
  return false;
}
