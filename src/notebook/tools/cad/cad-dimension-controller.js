import { isFreeSketchInput, updateToolbarSettings } from '../../toolbar/toolbar-settings.js';
import { PAGE_WIDTH, PAGE_HEIGHT } from '../../render/canvas-helpers.js';
import { segmentAtLength, fitsSheet, planCadScale } from './cad-drawing-scale.js';
// CAD owns targeting and sequence timing. Numeric recognition, calibrated
// samples and post-processing share the existing local recognition worker.
import { state, viewport } from '../../../shared/core/state.js';
import { showToast } from '../../../shared/ui-components/toast.js';
import { scheduleSave } from '../../../shared/persistence/autosave.js';
import { pushHistory, groupRecentInkHistory, flushHistory, syncHistoryToPage } from '../../history/history.js';
import { viewportCompositor } from '../../editor/viewport-compositor.js';
import { isTileWorkerAvailable, noteWorkerTileEdit } from '../../render/render-worker-client.js';
import { invalidateSpatialIndex, querySpatialIndicesForRect } from '../../ink-engine/spatial-index.js';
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
import { pageCadScale, cadUnitsToPx, formatCadLength, normalizeCadScaleDenominator, normalizeCadUnit } from './cad-scale.js';
import { on, emit } from '../../../shared/core/events.js';
import { getActiveUserSymbolProfile } from '../shapes/shapes.js';
import { resolveRecognitionPhysScale } from '../shapes/recognition-scale.js';
import { recognizeCadNumberInWorker } from '../shapes/recognition-worker-client.js';
import { previewCadScale, openPlacementPrompt, openLengthPrompt } from './cad-dimension-ui.js';
import { peekNumericInk } from '../shapes/recognition-ink.js';
import { getCadLayouts } from './cad-dimension-renderer.js';
import {
  CAD_DIM_MAX_ANNOT_DIM_PX, CAD_DIM_MIN_ANNOT_DIAG_PX, CAD_MIN_LENGTH_PX, CAD_MAX_INPUT_STROKES,
  computeStrokeBBox, findCandidateLineForAnnotation, continuesCadWriting, continuesCadCrossbar, cadInputDelay,
  isStraightLineStroke, recognizeCadWriting, resizeLineStrokeToLength
} from './cad-dimensioning.js';

let pending = null;
let placement = null;
let generation = 0;
let closePreview;

export function cancelPendingCadDimension() {
  closePreview?.();
  closePreview = null;
  placement?.dispose();
  placement = null;
  pending?.ui.dispose();
  clearTimeout(pending?.timer);
  pending = null;
  generation++;
}

export function startCadPlacement(preselected) {
  cancelPendingCadDimension();
  placement = openPlacementPrompt(cancelPendingCadDimension, (page, line, offset) => {
    if (!state.cadEnabled) {
      cancelPendingCadDimension();
      return;
    }
    if (!state.pages.includes(page) || !page.strokes.includes(line) ||
        !isStraightLineStroke(line, CAD_MIN_LENGTH_PX)) {
      placement?.reset();
      return;
    }
    if (line.cadDimOffset !== offset) {
      flushHistory();
      if (state.pages[state.activePageIndex] !== page) {
        state.activePageIndex = page.index;
        syncHistoryToPage();
        emit('editor:page-count-changed');
      }
      if (offset == null) delete line.cadDimOffset;
      else { line.cadDimOffset = offset; line.cadGeometry = true; }
      invalidateStrokePacked(line);
      viewportCompositor.renderNow({ pageData: page, reason: 'cadPlacement' });
      pushHistory({ immediate: true });
      scheduleSave({ pageId: page.pageId });
    }
    placement?.reset(offset == null
      ? 'Quota rimossa · Seleziona un segmento'
      : 'Quota salvata · Seleziona un altro segmento');
  }, preselected);
}

on('history:restore', cancelPendingCadDimension);
on('editor:page-count-changed', () => {
  if (pending && state.pages[state.activePageIndex] !== pending.pageData) cancelPendingCadDimension();
});
on('settings:profile-switch', cancelPendingCadDimension);
on('toolbar-settings:changed', ({ changed }) => {
  if (changed?.some(key => ['activeTool', 'pageOrientation', 'cadEnabled', 'cadShowDimensions', 'cadUnit', 'cadScaleDenominator', 'cadPageScales', 'reset', 'init'].includes(key))) {
    cancelPendingCadDimension();
  }
});

function current(job) {
  const { pageData, line } = job;
  if (job.generation !== generation || !state.cadEnabled ||
      state.pages[state.activePageIndex] !== pageData ||
      job.unit !== state.cadUnit || job.denominator !== pageCadScale(state) ||
      !pageData.strokes?.includes(line) || line.points !== job.linePoints ||
      line.cadDimOffset !== job.offset) return false;
  const a = line.points[0], b = line.points.at(-1);
  return !!a && !!b && a.x === job.ax && a.y === job.ay && b.x === job.bx && b.y === job.by &&
    job.strokes.every(s => pageData.strokes.includes(s));
}

// Use the visible ink for targeting, the pre-stabilization trace for recognition.
export function prepareCadInput(stroke, pageData) {
  if (placement || isFreeSketchInput() || !state.cadEnabled || !pageData?.strokes) return null;
  if (pending && (pending.pageData !== pageData || !current(pending))) cancelPendingCadDimension();
  const scale = resolveRecognitionPhysScale({
    scale: stroke.captureScale || viewport.scale, platform: state.platform?.family,
    physicalDensityRatio: state.platform?.physicalDensityRatio
  });
  const box = computeStrokeBBox(stroke);
  if (!box || stroke.tool === 'highlighter' || stroke.isShape ||
      Math.max(box.w, box.h) * scale > CAD_DIM_MAX_ANNOT_DIM_PX) {
    cancelPendingCadDimension();
    return null;
  }

  let job = pending;
  // Do not copy samples for unrelated ink. Once a line is targeted use the
  // same trajectory for spatial continuity and the worker's digit groups.
  const trace = job ? peekNumericInk(stroke) : null;
  const rawBox = trace && computeStrokeBBox({ points: trace });
  if (job && (job.physScale !== scale || performance.now() - job.lastTime > 3500 ||
      !rawBox || (!continuesCadWriting(job.lastBox, rawBox, job.angleRad, scale, job.height, job.anchor) &&
       !continuesCadCrossbar(job.input, { points: trace }, job.angleRad, scale, job.height)))) {
    cancelPendingCadDimension();
    job = null;
  }
  if (!job) {
    if (box.diag * scale < CAD_DIM_MIN_ANNOT_DIAG_PX) return null;
    const layouts = state.cadShowDimensions ? getCadLayouts(pageData.strokes) : null;
    let targets = pageData.strokes;
    if (targets.length > 30) {
      // The centre gate is at most 98 px along and 68 px across the line.
      // Keep explicitly placed dimensions even when far from their segment.
      const indices = querySpatialIndicesForRect(pageData, box, 120 / scale);
      const nearby = new Set(indices.map(i => targets[i]));
      if (layouts) for (const { stroke: line } of layouts) nearby.add(line);
      targets = [...nearby];
    }
    const hit = findCandidateLineForAnnotation(targets, box, null, { physScale: scale, layouts });
    if (!hit) return null;
    const line = hit.stroke;
    const a = line.points[0], b = line.points.at(-1);
    job = {
      generation, pageData, line, linePoints: line.points, offset: line.cadDimOffset,
      ax: a.x, ay: a.y, bx: b.x, by: b.y, unit: state.cadUnit,
      denominator: pageCadScale(state, pageData), angleRad: hit.uprightAngleRad,
      physScale: scale, strokes: [], input: [], height: 0
    };
  }
  const points = trace ?? peekNumericInk(stroke);
  const bounds = rawBox ?? computeStrokeBBox({ points });
  if (!bounds) {
    cancelPendingCadDimension();
    return null;
  }
  return { job, box, bounds, diag: bounds.diag * scale, points };
}

export function commitCadInput(stroke, input) {
  const { job, box, bounds, diag, points } = input;
  if (job.generation !== generation) return;
  if (job.strokes.length >= CAD_MAX_INPUT_STROKES) {
    cancelPendingCadDimension();
    return;
  }
  if (!job.ui) {
    job.ui = openLengthPrompt(job, box, cancelPendingCadDimension, value => {
      if (state.isDrawing || state.currentStroke) return;
      if (pending !== job || !current(job)) {
        cancelPendingCadDimension();
        return;
      }
      if (applyDimension(job, { value })) cancelPendingCadDimension();
    }, strokes => readAmount(job, strokes, 0, 1));
  }
  pending = job;
  job.revision = job.ui.writing();
  job.lastTime = performance.now();
  job.lastBox = bounds;
  if (diag >= job.height * 0.65) job.anchor = bounds;
  job.height = Math.max(job.height, diag);
  job.strokes.push(stroke);
  job.input.push({ points });
  clearTimeout(job.timer);
  job.timer = setTimeout(flushPending, cadInputDelay(job.strokes.length, diag, job.height));
}

function flushPending() {
  if (!pending) return;
  const job = pending;
  clearTimeout(job.timer);
  if (!current(job)) return cancelPendingCadDimension();
  if (state.currentStroke || state.isDrawing) {
    // When the timer fires during a pen movement, wait for the next release.
    job.timer = setTimeout(flushPending, 100);
    return;
  }
  void readAmount(job, job.input, job.angleRad, job.physScale, job.revision);
}

async function readAmount(job, strokes, angleRad, physScale, revision) {
  const userProfile = getActiveUserSymbolProfile();
  const count = job.input.length;
  const payload = { strokes, angleRad, physScale, preview: true };
  let result;
  try {
    const task = recognizeCadNumberInWorker(payload);
    if (task) result = await task;
  } catch {
    // A worker failure is different from a valid no-match result.
  }
  if (pending !== job || count !== job.input.length) return;
  if (!current(job) || userProfile !== getActiveUserSymbolProfile()) return cancelPendingCadDimension();
  if (result === undefined) {
    result = recognizeCadWriting(strokes, angleRad, { userProfile, physScale, preview: true, predictDigit: () => null });
  }
  // L'anteprima non consuma l'inchiostro. Una cifra successiva può ancora
  // estendere la sequenza, anche quando il worker ha già restituito un valore.
  if (revision !== undefined) job.ui.suggest(result, revision);
  return result;
}

function _invalidateStrokeCaches(stroke, pageData) {
  if (!stroke) return;
  if (pageData) invalidateTilesForStroke(pageData, stroke);
  invalidateStrokeBBox(stroke);
  invalidateStrokePacked(stroke);
  invalidateStrokeLiveWidths(stroke);
  invalidateStrokeRenderVectors(stroke);
}

function applyDimension(job, recog) {
  const { pageData, line: targetLine, strokes: activeDigitStrokes } = job;
  if (!isStraightLineStroke(targetLine, CAD_MIN_LENGTH_PX)) return;
  const oldLayouts = state.cadShowDimensions ? getCadLayouts(pageData.strokes) : [];
  const denom = normalizeCadScaleDenominator(pageCadScale(state));
  const unit = normalizeCadUnit(state.cadUnit);
  const targetLenPx = cadUnitsToPx(recog.value, denom, unit);
  if (!Number.isFinite(targetLenPx) || targetLenPx < CAD_MIN_LENGTH_PX) {
    showToast('Quota fuori intervallo consentito per questo foglio', 'info');
    return false;
  }

  const segment = segmentAtLength(targetLine, targetLenPx);
  if (!fitsSheet(segment, PAGE_WIDTH, PAGE_HEIGHT, (targetLine.size || 1) / 2)) {
    requestCadScale(undefined, job, segment);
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
  groupRecentInkHistory(pageData, activeDigitStrokes);
  const removeSet = new Set(activeDigitStrokes);
  pageData.strokes = pageData.strokes.filter(s => !removeSet.has(s));

  targetLine.points = resize.newPoints;
  targetLine.isShape = true;
  targetLine.cadGeometry = true;
  targetLine.smoothing = 0;
  targetLine.postBaked = true;
  _invalidateStrokeCaches(targetLine, pageData);

  ensurePageTileMeta(pageData);
  syncPageTileMetaStrokesLength(pageData);
  invalidatePageOverview(pageData);
  invalidateSpatialIndex(pageData);
  noteWorkerTileEdit(pageData, dirty, resize.newPoints[resize.newPoints.length - 1]);

  // Include anche la vecchia e la nuova quota manuale, distanti dal tratto.
  if (state.cadShowDimensions) {
    const next = new Map(getCadLayouts(pageData.strokes).map(slot => [slot.stroke, slot.geom]));
    for (const { stroke, geom } of oldLayouts) {
      const after = next.get(stroke);
      if (stroke !== targetLine && after?.offset === geom.offset) continue;
      for (const g of [geom, after]) {
        if (!g) continue;
        const b = g.bbox;
        dirty = mergeDirtyBBox(dirty, b.minX - 20, b.maxX + 20, b.minY - 20, b.maxY + 20);
      }
    }
  }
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

// Called only for an explicit scale command or an out-of-page dimension.
export function requestCadScale(to, job = null, segment = null) {
  const page = state.pages[state.activePageIndex];
  if (!page || state.isDrawing || state.currentStroke) return;
  const from = pageCadScale(state, page);
  if (to === from) return;
  if (!job) cancelPendingCadDimension();
  const digits = job?.strokes ?? [];
  const target = job?.line;
  const plan = planCadScale({ strokes: page.strokes, width: PAGE_WIDTH, height: PAGE_HEIGHT,
    from, to, target, segment, digits });
  if (!plan) {
    showToast('Disegno fuori pagina o quota troppo piccola. Scegli un’altra scala o misura.', 'info');
    return;
  }
  const token = generation;
  const count = page.strokes.length;
  const commit = () => {
    if (page !== state.pages[state.activePageIndex]) return cancelPendingCadDimension();
    const present = new Set(page.strokes);
    if (token !== generation || (job && !current(job)) ||
        pageCadScale(state) !== from || state.isDrawing || state.currentStroke ||
        count !== present.size || plan.items.some(i => !present.has(i.stroke) || i.stroke.points !== i.original)) {
      cancelPendingCadDimension();
      return;
    }
    flushHistory();
    if (job) {
      groupRecentInkHistory(page, digits);
      page.strokes = page.strokes.filter(s => !digits.includes(s));
    }
    for (const { stroke, points, offset } of plan.items) {
      stroke.points = points;
      stroke.cadGeometry = true;
      if (offset) stroke.cadDimOffset = offset;
      if (stroke === target) {
        stroke.isShape = true;
        stroke.smoothing = 0;
        stroke.postBaked = true;
      }
      _invalidateStrokeCaches(stroke);
    }
    cancelPendingCadDimension();
    updateToolbarSettings({ cadEnabled: true, cadPageScales: { ...state.cadPageScales, [page.pageId]: plan.to } },
      { silent: true, persistLast: false });
    emit('cad:scale-updated');
    invalidateSpatialIndex(page);
    syncPageTileMetaStrokesLength(page);
    viewportCompositor.invalidateAndRender(page, null);
    pushHistory({ immediate: true });
    scheduleSave({ pageId: page.pageId });
  };
  if (!plan.items.length) commit();
  else closePreview = previewCadScale(plan, from, target, commit, cancelPendingCadDimension);
}
