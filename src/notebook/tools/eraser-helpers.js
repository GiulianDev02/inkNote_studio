/**
 * @module features/tools/eraser-helpers
 *
 * Utility pure per lo strumento gomma: opzioni di ridisegno senza allocazioni
 * sincrone della cache tile e aggiornamento in-place dell'array tratti per
 * preservare `meta.strokesRef` sulle tile non toccate.
 */

/**
 * Restituisce le opzioni da passare a `redrawPageCanvas` durante un batch attivo
 * della gomma: disabilita la ricostruzione sincrona delle tile sia sul canvas
 * base (`skipCacheBuild`) sia sull'overlay HD (`skipHdCacheBuild`) per evitare
 * allocazioni GPU/Skia a 60 fps.
 */
export function buildEraserRedrawOptions(dirtyRect = null) {
  return {
    ...(dirtyRect ? { dirtyRect } : {}),
    skipCacheBuild: true,
    skipHdCacheBuild: true
  };
}

/**
 * Sostituisce il contenuto di `target` in-place copiando gli elementi di `source`
 * senza cambiare il riferimento all'array `pageData.strokes`.
 * In questo modo `_ensurePageTileMetaForExplicitSync` non incrementa `pageRev`
 * sull'intera pagina e invalida solo le tile intersecate da `dirtyRect`.
 */
export function replaceArrayInPlace(target, source) {
  if (!Array.isArray(target) || !Array.isArray(source)) return target;
  target.length = 0;
  for (let i = 0; i < source.length; i++) {
    target.push(source[i]);
  }
  return target;
}
