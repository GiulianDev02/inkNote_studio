/**
 * @module notebook/tools/cad/cad-dimension-controller
 *
 * Coordina il buffer temporale (~900 ms di pausa) per la quotatura automatica:
 * quando `state.cadEnabled` è attivo e l'utente scrive un numero (es. `5` o `4,50`)
 * vicino al punto medio di una linea retta, i tratti vengono raggruppati, ruotati
 * lungo la retta, riconosciuti, rimossi dal foglio e la linea viene ridimensionata
 * alla lunghezza reale esatta con un singolo passo atomico di Annulla/Ripristina.
 */

import { state, viewport } from '../../../shared/core/state.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import { pushHistory } from '../../history/history.js';
import { viewportCompositor } from '../../editor/viewport-compositor.js';
import { isTileWorkerAvailable, noteWorkerTileEdit } from '../../render/render-worker-client.js';
import { invalidateSpatialIndex } from '../../ink-engine/spatial-index.js';
import {
  ensurePageTileMeta,
  invalidateTilesForStroke,
  syncPageTileMetaStrokesLength
} from '../../render/tiles/tile-cache.js';
import { invalidatePageOverview } from '../../render/tiles/page-overview-cache.js';
import {
  invalidateStrokeBBox,
  invalidateStrokePacked,
  mergeDirtyBBox
} from '../../render/stroke-geometry.js';
import {
  invalidateStrokeLiveWidths,
  invalidateStrokeRenderVectors
} from '../../render/stroke-renderer.js';
import { cadUnitsToPx, formatCadLength, normalizeCadScaleDenominator, normalizeCadUnit } from './cad-scale.js';
import {
  CAD_DIM_MAX_ANNOT_DIM_PX,
  CAD_DIM_MIN_ANNOT_DIAG_PX,
  computeStrokeBBox,
  computeStrokesBBox,
  findCandidateLineForAnnotation,
  isStraightLineStroke,
  recognizeCadNumberSequence,
  resizeLineStrokeToLength
} from './cad-dimensioning.js';

export const CAD_DIM_COMMIT_DELAY_MS = 900;
const MIN_TARGET_LINE_PX = 8;
const MAX_TARGET_LINE_PX = 5000;

let _timer = null;
let _pending = null; // { pageData, targetLine, angleRad, strokes: [] }

function _clearTimer() {
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }
}

/**
 * Annulla in sicurezza eventuale quotatura in sospeso (es. cambio pagina o chiusura quaderno).
 */
export function cancelPendingCadDimension() {
  _clearTimer();
  _pending = null;
}

/**
 * Mette in pausa il commit finché l'utente sta tracciando il tratto successivo dello stesso numero.
 */
export function notifyCadStrokeStarted() {
  if (_pending) {
    _clearTimer();
  }
}

/**
 * Determina rapidamente se uno stroke appena terminato è un potenziale tratto numerico
 * di quotatura vicino al punto medio di una linea retta esistente.
 * Usato anche in `ink.js` per evitare che `snapNumbers` o `snapLines` interferiscano
 * con la sequenza di cifre (es. un `1` verticale o un `4`).
 *
 * @param {object} stroke
 * @param {object} pageData
 * @returns {boolean}
 */
export function isPotentialCadDimensionStroke(stroke, pageData) {
  if (!state.cadEnabled || !stroke || !pageData || !Array.isArray(pageData.strokes)) return false;
  if (stroke.tool === 'highlighter' || stroke.isShape) return false;
  if (isStraightLineStroke(stroke, 28)) return false;

  const bbox = computeStrokeBBox(stroke);
  if (!bbox) return false;
  if (bbox.diag < CAD_DIM_MIN_ANNOT_DIAG_PX) return false;
  if (Math.max(bbox.w, bbox.h) > CAD_DIM_MAX_ANNOT_DIM_PX) return false;

  const exclude = new Set([stroke]);
  if (_pending && _pending.pageData === pageData) {
    for (const s of _pending.strokes) exclude.add(s);
  }
  return Boolean(findCandidateLineForAnnotation(pageData.strokes, bbox, exclude));
}

function _invalidateStrokeCaches(stroke, pageData) {
  if (!stroke) return;
  if (pageData) invalidateTilesForStroke(pageData, stroke);
  invalidateStrokeBBox(stroke);
  invalidateStrokePacked(stroke);
  invalidateStrokeLiveWidths(stroke);
  invalidateStrokeRenderVectors(stroke);
}

function _flushPendingCadDimension() {
  _clearTimer();
  const job = _pending;
  _pending = null;
  if (!job || !state.cadEnabled) return false;

  const { pageData, targetLine, strokes } = job;
  if (!pageData || !Array.isArray(pageData.strokes) || !targetLine || !Array.isArray(strokes) || strokes.length === 0) {
    return false;
  }

  // Verifica che linea target e tratti di cifra esistano ancora nella pagina
  if (!pageData.strokes.includes(targetLine)) return false;
  if (!isStraightLineStroke(targetLine, 12)) return false;

  const activeDigitStrokes = strokes.filter(s => pageData.strokes.includes(s));
  if (activeDigitStrokes.length === 0) return false;

  const a = targetLine.points[0];
  const b = targetLine.points[targetLine.points.length - 1];
  const lineAngleRad = Math.atan2(b.y - a.y, b.x - a.x);

  const recog = recognizeCadNumberSequence(activeDigitStrokes, lineAngleRad, {
    recognitionScale: viewport?.scale || 1.0
  });
  if (!recog) return false;

  const denom = normalizeCadScaleDenominator(state.cadScaleDenominator);
  const unit = normalizeCadUnit(state.cadUnit);
  const targetLenPx = cadUnitsToPx(recog.value, denom, unit);
  if (!Number.isFinite(targetLenPx) || targetLenPx < MIN_TARGET_LINE_PX || targetLenPx > MAX_TARGET_LINE_PX) {
    showToast('Quota fuori intervallo consentito per questo foglio', 'info');
    return false;
  }

  const resize = resizeLineStrokeToLength(targetLine, targetLenPx, { anchor: 'start' });
  if (!resize) return false;

  // 1) Calcola area sporca unendo vecchia+nuova linea e cifre rimosse
  let dirty = resize.dirtyBBox;
  for (const ds of activeDigitStrokes) {
    const db = computeStrokeBBox(ds);
    if (db) {
      dirty = mergeDirtyBBox(dirty, db.minX - 24, db.maxX + 24, db.minY - 24, db.maxY + 24);
    }
    _invalidateStrokeCaches(ds, pageData);
  }
  _invalidateStrokeCaches(targetLine, pageData);

  // 2) Rimuove i tratti del numero scritto e aggiorna la lunghezza della linea
  const removeSet = new Set(activeDigitStrokes);
  pageData.strokes = pageData.strokes.filter(s => !removeSet.has(s));

  targetLine.points = resize.newPoints;
  targetLine.isShape = true;
  targetLine.smoothing = 0;
  targetLine.postBaked = true;
  _invalidateStrokeCaches(targetLine, pageData);

  ensurePageTileMeta(pageData);
  syncPageTileMetaStrokesLength(pageData);
  invalidatePageOverview(pageData);
  invalidateSpatialIndex(pageData);
  noteWorkerTileEdit(pageData, dirty, resize.newPoints[resize.newPoints.length - 1]);

  viewportCompositor.invalidateAndRender(pageData, dirty || null, {
    allowSyncTransient: true,
    allowDuringDrawing: true,
    scheduleWorkerRefetch: isTileWorkerAvailable()
  });

  scheduleSave({ pageId: pageData.pageId });
  pushHistory({ immediate: true });

  showToast(`Quota applicata: ${formatCadLength(recog.value, unit)}`, 'success');
  return true;
}

/**
 * Accoda un tratto numerico potenziale nel buffer di quotatura CAD della sua linea target.
 * Se l'utente passa a quotare un'altra linea o un'altra pagina, tenta prima il flush della
 * sequenza precedente.
 *
 * @param {object} stroke
 * @param {object} pageData
 * @returns {boolean} true se il tratto è stato preso in carico dal buffer CAD
 */
export function notifyCadPotentialStrokeCommitted(stroke, pageData) {
  if (!state.cadEnabled || !stroke || !pageData || !Array.isArray(pageData.strokes)) return false;

  const exclude = new Set([stroke]);
  if (_pending && _pending.pageData === pageData) {
    for (const s of _pending.strokes) exclude.add(s);
  }

  const bbox = computeStrokeBBox(stroke);
  if (!bbox) return false;

  const cand = findCandidateLineForAnnotation(pageData.strokes, bbox, exclude);
  if (!cand) return false;

  if (_pending && (_pending.pageData !== pageData || _pending.targetLine !== cand.stroke)) {
    _flushPendingCadDimension();
  }

  if (!_pending) {
    _pending = {
      pageData,
      targetLine: cand.stroke,
      angleRad: cand.uprightAngleRad,
      strokes: [stroke]
    };
  } else {
    // Controllo di prossimità rispetto al gruppo di cifre corrente
    const groupBox = computeStrokesBBox(_pending.strokes);
    if (groupBox) {
      const dist = Math.hypot(bbox.cx - groupBox.cx, bbox.cy - groupBox.cy);
      if (dist > Math.max(96, groupBox.w + bbox.w + 48)) {
        _flushPendingCadDimension();
        _pending = {
          pageData,
          targetLine: cand.stroke,
          angleRad: cand.uprightAngleRad,
          strokes: [stroke]
        };
      } else {
        _pending.strokes.push(stroke);
      }
    } else {
      _pending.strokes.push(stroke);
    }
  }

  _clearTimer();
  _timer = setTimeout(() => {
    _flushPendingCadDimension();
  }, CAD_DIM_COMMIT_DELAY_MS);

  return true;
}
