/**
 * @module notebook/editor/viewport-compositor-helpers
 *
 * Logica pura (zero DOM / zero Worker) per il dimensionamento del compositor
 * unificato su viewport (`#viewportCompositorCanvas` / `#viewportLiveCanvas`)
 * e per il calcolo dei sub-rettangoli visibili delle pagine.
 */

export function computeViewportBackingDpr({
  deviceDpr = 1,
  perfTier = 'balanced',
  isIOS = false,
  isAndroid = false,
  vpWidth = 1,
  vpHeight = 1,
  maxPixels = 4_000_000,
  maxDprOverride = null
} = {}) {
  const safeDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  let tierMaxDpr = 2.0;
  if (perfTier === 'low') {
    tierMaxDpr = isIOS ? 1.25 : (isAndroid ? 1.35 : 1.5);
  } else if (perfTier === 'high') {
    tierMaxDpr = isIOS ? 2.0 : (isAndroid ? 2.5 : 2.5);
  } else {
    tierMaxDpr = isIOS ? 1.5 : (isAndroid ? 2.0 : 2.0);
  }

  let dpr = Math.min(safeDeviceDpr, tierMaxDpr);
  if (Number.isFinite(maxDprOverride) && maxDprOverride > 0) {
    dpr = Math.min(dpr, maxDprOverride);
  }

  const safeW = Math.max(1, Number.isFinite(vpWidth) ? vpWidth : 1);
  const safeH = Math.max(1, Number.isFinite(vpHeight) ? vpHeight : 1);
  const safeMaxPixels = Math.max(64_000, Number.isFinite(maxPixels) ? maxPixels : 4_000_000);

  const areaCap = Math.sqrt(safeMaxPixels / (safeW * safeH));
  if (areaCap < dpr) {
    dpr = areaCap;
  }

  return Math.max(0.75, Math.floor(dpr * 100 + 1e-6) / 100);
}

/**
 * Calcola la porzione visibile di una pagina nel viewport in coordinate logiche A4
 * insieme alla trasformazione CSS -> pagina (`sx`, `sy`, `ox`, `oy`).
 */
export function computeVisiblePageSubRect(pageRect, vpRect, pageWidth = 794, pageHeight = 1123) {
  if (!pageRect || !vpRect || !(pageWidth > 0) || !(pageHeight > 0)) return null;
  if (!(pageRect.width > 1) || !(pageRect.height > 1)) return null;

  const interLeft = Math.max(pageRect.left, vpRect.left);
  const interRight = Math.min(pageRect.right, vpRect.right);
  const interTop = Math.max(pageRect.top, vpRect.top);
  const interBottom = Math.min(pageRect.bottom, vpRect.bottom);
  if (interRight <= interLeft || interBottom <= interTop) return null;

  const sx = pageRect.width / pageWidth;
  const sy = pageRect.height / pageHeight;
  const minX = Math.max(0, (interLeft - pageRect.left) / sx);
  const maxX = Math.min(pageWidth, (interRight - pageRect.left) / sx);
  const minY = Math.max(0, (interTop - pageRect.top) / sy);
  const maxY = Math.min(pageHeight, (interBottom - pageRect.top) / sy);
  if (maxX <= minX || maxY <= minY) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    sx,
    sy,
    ox: pageRect.left - vpRect.left,
    oy: pageRect.top - vpRect.top
  };
}

export function shouldScheduleCompositorWorkerJob(
  trackerMap,
  page,
  { pageRev, inkDark, tileTargetDpr, jobGen, isMoving = false }
) {
  if (!trackerMap || !page) return false;
  const prev = trackerMap.get(page);
  if (
    prev &&
    prev.pageRev === pageRev &&
    prev.inkDark === !!inkDark &&
    prev.tileTargetDpr === tileTargetDpr &&
    prev.jobGen === jobGen &&
    !(prev.isMoving && !isMoving)
  ) {
    if (isMoving && !prev.isMoving) {
      prev.isMoving = true;
    }
    return false;
  }
  trackerMap.set(page, {
    pageRev,
    inkDark: !!inkDark,
    tileTargetDpr,
    jobGen,
    isMoving: !!isMoving
  });
  return true;
}

export function hasUncoveredTileKeys(coveredSet, requestedKeys) {
  if (!Array.isArray(requestedKeys) || requestedKeys.length === 0) return false;
  if (!coveredSet || typeof coveredSet.has !== 'function') return true;
  for (let i = 0; i < requestedKeys.length; i++) {
    if (!coveredSet.has(requestedKeys[i])) return true;
  }
  return false;
}

/**
 * Stabilisce se una tile mancante in cache debba essere disegnata subito in sincrono
 * nel compositore invece di attendere il Worker.
 * A viewport fermo (`!isMoving`) o su pagine protette (`allowSyncPage`) non lascia mai
 * buchi bianchi indipendentemente dal numero di tratti.
 */
export function shouldRenderMissingTileTransiently({
  allowSyncPage = false,
  syncUncached = false,
  workerAvailable = true,
  isDrawing = false,
  allowDuringDrawing = false,
  hasHeavyOrPencil = false,
  strokeCount = 0
} = {}) {
  if (syncUncached || !workerAvailable) return true;
  if (isDrawing && !allowDuringDrawing) return false;
  if (allowSyncPage) return true;
  if (hasHeavyOrPencil) return false;
  return strokeCount <= 24;
}

/**
 * Decide se il completamento di un micro-batch del Worker debba attivare un ridisegno
 * intermedio del viewport: è utile solo quando il frame precedente aveva tile saltate
 * durante pan/zoom o fallback a bassa risoluzione, evitando di azzerare inutilmente
 * tile già disegnate in sincrono a nitidezza piena.
 */
export function shouldTriggerBatchRedraw({
  hadSkippedBlankTiles = false,
  hadBlurryFallback = false,
  hasPendingDownsamples = false
} = {}) {
  return Boolean(hadSkippedBlankTiles || hadBlurryFallback || hasPendingDownsamples);
}

/**
 * Mantiene protetta la pagina in `_pendingSyncTransientPages` finché tutte le sue tile
 * visibili non sono presenti in `TileCache`, evitando flash bianchi su ridisegni intermedi.
 */
export function shouldRetainSyncTransientPage({
  hasUncachedVisibleTiles = false,
  isVisible = true,
  isMoving = false
} = {}) {
  if (isVisible) return Boolean(hasUncachedVisibleTiles);
  return Boolean(isMoving);
}

/**
 * Determina se lo zoom corrente è in fascia panoramica (< 70% o `tileTargetDpr <= 0.625`),
 * dove conviene comporre una singola anteprima raster per pagina (`PageOverviewCache`)
 * anziché 20 tessere `lod0` per ogni pagina visibile.
 */
export function isOverviewZoomMode({ scale = 1, tileTargetDpr = 1 } = {}) {
  if (Number.isFinite(tileTargetDpr) && tileTargetDpr <= 0.625) {
    return true;
  }
  if (Number.isFinite(scale) && scale < 0.70) {
    if (scale >= 0.38 && Number.isFinite(tileTargetDpr) && tileTargetDpr >= 1.35) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Stabilisce se usare il layer `PageOverviewCache` come rendering principale in panoramica
 * oppure come fallback visivo anti-schermata-bianca su tile mancanti durante lo scrolling.
 */
export function shouldUseOverviewFallback({
  isOverviewZoom = false,
  isMoving = false,
  hasOverviewEntry = false,
  hasUncachedTiles = false
} = {}) {
  if (!hasOverviewEntry) return false;
  if (isOverviewZoom) return true;
  return Boolean(isMoving && hasUncachedTiles);
}

/**
 * Verifica se il contenuto già composto su `#viewportCompositorCanvas` può essere
 * riutilizzato per un ridisegno parziale dirty-rect (viewport fermo, stesse dimensioni,
 * stesso tema/pattern e nessuna selezione o stato di editing modificato).
 */
export function isCompositorFrameReusable(prevFrame, nextFrame) {
  if (!prevFrame || !nextFrame) return false;
  if (nextFrame.hasActiveOverlay || prevFrame.hasActiveOverlay) return false;
  if (nextFrame.isMoving) return false;
  return (
    prevFrame.pxW === nextFrame.pxW &&
    prevFrame.pxH === nextFrame.pxH &&
    prevFrame.backingDpr === nextFrame.backingDpr &&
    prevFrame.inkDark === nextFrame.inkDark &&
    prevFrame.bgPatternKey === nextFrame.bgPatternKey &&
    prevFrame.visibleKey === nextFrame.visibleKey
  );
}

/**
 * Mappa un `dirtyRect` in coordinate logiche pagina A4 nel rettangolo intero di pixel
 * del backing store di `#viewportCompositorCanvas` e nel relativo sub-rettangolo pagina
 * da ridisegnare, evitando clearRect sull'intero schermo ad ogni tratto.
 */
export function computeCompositorDirtyPixelBox({
  dirtyRect,
  vis,
  backingDpr = 1,
  canvasW = 0,
  canvasH = 0,
  pageWidth = 794,
  pageHeight = 1123,
  padPx = 2
} = {}) {
  if (!dirtyRect || !vis || !(backingDpr > 0) || !(canvasW > 0) || !(canvasH > 0)) {
    return { visible: false };
  }
  if (!(vis.sx > 0) || !(vis.sy > 0)) return { visible: false };
  const rawMinX = dirtyRect.minX;
  const rawMinY = dirtyRect.minY;
  const rawMaxX = dirtyRect.maxX;
  const rawMaxY = dirtyRect.maxY;
  if (
    !Number.isFinite(rawMinX) ||
    !Number.isFinite(rawMinY) ||
    !Number.isFinite(rawMaxX) ||
    !Number.isFinite(rawMaxY)
  ) {
    return { visible: false };
  }

  const cMinX = Math.max(0, vis.minX, rawMinX);
  const cMaxX = Math.min(pageWidth, vis.maxX, rawMaxX);
  const cMinY = Math.max(0, vis.minY, rawMinY);
  const cMaxY = Math.min(pageHeight, vis.maxY, rawMaxY);
  if (cMaxX <= cMinX || cMaxY <= cMinY) {
    return { visible: false };
  }

  const safePad = Math.max(0, Math.ceil(padPx));
  const px0 = Math.max(0, Math.floor((vis.ox + cMinX * vis.sx) * backingDpr) - safePad);
  const py0 = Math.max(0, Math.floor((vis.oy + cMinY * vis.sy) * backingDpr) - safePad);
  const px1 = Math.min(canvasW, Math.ceil((vis.ox + cMaxX * vis.sx) * backingDpr) + safePad);
  const py1 = Math.min(canvasH, Math.ceil((vis.oy + cMaxY * vis.sy) * backingDpr) + safePad);
  const pw = px1 - px0;
  const ph = py1 - py0;
  if (pw <= 0 || ph <= 0) {
    return { visible: false };
  }

  const pMinX = Math.max(0, (px0 / backingDpr - vis.ox) / vis.sx);
  const pMaxX = Math.min(pageWidth, (px1 / backingDpr - vis.ox) / vis.sx);
  const pMinY = Math.max(0, (py0 / backingDpr - vis.oy) / vis.sy);
  const pMaxY = Math.min(pageHeight, (py1 / backingDpr - vis.oy) / vis.sy);
  if (pMaxX <= pMinX || pMaxY <= pMinY) {
    return { visible: false };
  }

  return {
    visible: true,
    px0,
    py0,
    px1,
    py1,
    pw,
    ph,
    pageDirtyRect: {
      minX: pMinX,
      minY: pMinY,
      maxX: pMaxX,
      maxY: pMaxY
    }
  };
}

/**
 * Pianifica la strategia di commit dopo lo stamp O(1) di uno stroke (o forma)
 * su `TileCache` e `PageOverviewCache`, garantendo zero flash/sparizioni senza
 * lavoro Worker superfluo in panoramica già aggiornata.
 */
export function resolveDirectStampCommitPlan({
  stampRes = null,
  ovStamped = false,
  isOverviewZoom = false,
  hasAnyOverviewEntry = false,
  workerAvailable = true,
  tool = 'pen',
  recognitionHadUpdates = false
} = {}) {
  const hasMissingTiles = !stampRes || stampRes.patched < stampRes.touched || stampRes.invalidated > 0;
  const hasStaleOverview = Boolean(isOverviewZoom && !ovStamped && hasAnyOverviewEntry);
  const overviewHandledDirect = Boolean(isOverviewZoom && ovStamped);
  const needsUncachedTileFill = !overviewHandledDirect && (
    !stampRes ||
    stampRes.patched === 0 ||
    stampRes.invalidated > 0 ||
    (hasMissingTiles && tool === 'pencil')
  );
  const keepTileFill = Boolean(
    workerAvailable && (needsUncachedTileFill || hasStaleOverview)
  );
  const needsWorkerRefresh = Boolean(
    recognitionHadUpdates ||
    hasStaleOverview ||
    (!overviewHandledDirect && hasMissingTiles)
  );
  const allowSyncTransient = Boolean(
    !workerAvailable ||
    recognitionHadUpdates ||
    (!overviewHandledDirect && hasMissingTiles && tool !== 'pencil')
  );
  return {
    hasMissingTiles,
    hasStaleOverview,
    keepTileFill,
    needsWorkerRefresh,
    allowSyncTransient
  };
}

/**
 * Decide se uno stroke con `_pendingTileFill` debba essere disegnato nel pass
 * corrente del compositore (evitando doppio disegno sopra tile già in cache).
 */
export function shouldDrawPendingTileFillInPass({
  pendingTileFill = false,
  isOverviewZoom = false,
  clipTilesCount = 0
} = {}) {
  if (!pendingTileFill) return true;
  if (isOverviewZoom) return true;
  return clipTilesCount > 0;
}

