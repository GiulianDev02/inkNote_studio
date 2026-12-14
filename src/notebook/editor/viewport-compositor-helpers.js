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
  vpWidth = 1,
  vpHeight = 1,
  maxPixels = 4_000_000,
  maxDprOverride = null
} = {}) {
  const safeDeviceDpr = Math.max(1, Number.isFinite(deviceDpr) ? deviceDpr : 1);
  let tierMaxDpr = 2.0;
  if (perfTier === 'low') {
    tierMaxDpr = isIOS ? 1.25 : 1.5;
  } else if (perfTier === 'high') {
    tierMaxDpr = isIOS ? 2.0 : 2.5;
  } else {
    tierMaxDpr = isIOS ? 1.5 : 2.0;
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

export function shouldScheduleCompositorWorkerJob(trackerMap, page, { pageRev, inkDark, tileTargetDpr, jobGen }) {
  if (!trackerMap || !page) return false;
  const prev = trackerMap.get(page);
  if (
    prev &&
    prev.pageRev === pageRev &&
    prev.inkDark === !!inkDark &&
    prev.tileTargetDpr === tileTargetDpr &&
    prev.jobGen === jobGen
  ) {
    return false;
  }
  trackerMap.set(page, {
    pageRev,
    inkDark: !!inkDark,
    tileTargetDpr,
    jobGen
  });
  return true;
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
  hasHeavyOrPencil = false,
  strokeCount = 0
} = {}) {
  if (syncUncached || !workerAvailable) return true;
  if (isDrawing) return false;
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
  return Boolean(
    (Number.isFinite(scale) && scale < 0.70) ||
    (Number.isFinite(tileTargetDpr) && tileTargetDpr <= 0.625)
  );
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
