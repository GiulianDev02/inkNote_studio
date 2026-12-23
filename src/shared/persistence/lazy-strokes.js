/**
 * @module features/persistence/lazy-strokes
 *
 * Definisce una proprietà `strokes` con decompressione lazy su un oggetto pagina:
 * i tratti packed caricati da IndexedDB vengono espansi in oggetti punto solo al
 * primo accesso effettivo (rendering, modifica), evitando allocazioni
 * inutili all'apertura di quaderni con molte pagine.
 *
 * Supporta inoltre il controllo non invasivo (`isPageStrokesUnpacked`,
 * `peekUnpackedStrokes`) e la ri-compattazione lossless (`recompactLazyStrokes`)
 * per pagine lontane dal viewport.
 */

const _lazyControllers = new WeakMap();

/**
 * Collega la proprietà `strokes` (enumerabile, configurabile) a `target`.
 *
 * @template T extends object
 * @param {T} target
 * @param {Array} rawStrokes
 * @param {(raw: Array) => Array} unpackFn
 * @param {{ alreadyUnpacked?: boolean, onReunpack?: (target: T, strokes: Array) => void }} [opts]
 * @returns {T}
 */
export function attachLazyStrokes(target, rawStrokes, unpackFn, opts = {}) {
  if (!target || typeof target !== 'object') return target;
  if (typeof unpackFn !== 'function') {
    target.strokes = Array.isArray(rawStrokes) ? rawStrokes : [];
    return target;
  }

  const hasRaw = Array.isArray(rawStrokes) && rawStrokes.length > 0;
  const onReunpack = typeof opts.onReunpack === 'function' ? opts.onReunpack : null;

  let pendingRaw = (!opts.alreadyUnpacked && hasRaw) ? rawStrokes : null;
  let cached = (!opts.alreadyUnpacked && hasRaw)
    ? null
    : (Array.isArray(rawStrokes) ? rawStrokes : []);

  Object.defineProperty(target, 'strokes', {
    enumerable: true,
    configurable: true,
    get() {
      if (cached === null) {
        const raw = pendingRaw;
        pendingRaw = null;
        cached = raw ? unpackFn(raw) : [];
        if (onReunpack) onReunpack(target, cached);
      }
      return cached;
    },
    set(val) {
      pendingRaw = null;
      cached = Array.isArray(val) ? val : [];
    }
  });

  _lazyControllers.set(target, {
    isUnpacked: () => cached !== null,
    peek: () => cached,
    peekRaw: () => pendingRaw,
    recompact: (packFn) => {
      if (cached === null || typeof packFn !== 'function' || cached.length === 0) {
        return 0;
      }
      const packed = packFn(cached);
      if (!Array.isArray(packed)) return 0;
      pendingRaw = packed;
      cached = null;
      return packed.length;
    }
  });

  return target;
}

/**
 * Verifica se `target.strokes` è già espanso in memoria senza attivare il getter lazy.
 */
export function isPageStrokesUnpacked(target) {
  if (!target || typeof target !== 'object') return false;
  const ctrl = _lazyControllers.get(target);
  if (ctrl) return ctrl.isUnpacked();
  const desc = Object.getOwnPropertyDescriptor(target, 'strokes');
  return Boolean(desc && 'value' in desc && Array.isArray(desc.value));
}

/**
 * Restituisce l'array `strokes` solo se già espanso in memoria, altrimenti `null`
 * senza mai innescare la decompressione lazy.
 */
export function peekUnpackedStrokes(target) {
  if (!target || typeof target !== 'object') return null;
  const ctrl = _lazyControllers.get(target);
  if (ctrl) return ctrl.peek();
  const desc = Object.getOwnPropertyDescriptor(target, 'strokes');
  return (desc && 'value' in desc && Array.isArray(desc.value)) ? desc.value : null;
}

/**
 * Read-only source for thumbnails and export. Never transfer its buffers
 * directly: a page and its undo history can share the same packed data.
 */
export function peekPackedStrokes(target) {
  return _lazyControllers.get(target)?.peekRaw() ?? null;
}

/**
 * Ri-compatta in `pendingRaw` i tratti di una pagina già salvata/pulita
 * liberando gli oggetti JS dei punti finché la pagina non torna visibile.
 *
 * @returns {number} Numero di tratti ri-compattati (0 se non applicabile).
 */
export function recompactLazyStrokes(target, packFn) {
  if (!target || typeof target !== 'object') return 0;
  const ctrl = _lazyControllers.get(target);
  return ctrl ? ctrl.recompact(packFn) : 0;
}
