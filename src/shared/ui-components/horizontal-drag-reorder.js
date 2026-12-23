/**
 * @module shared/components/horizontal-drag-reorder
 *
 * Helper riutilizzabile per il riordino orizzontale via Pointer Events con
 * long-press (stile iOS/Android) per barre e dock compatti.
 *
 * Gestisce:
 *  - Long-press configurabile (cancellato se ci si sposta oltre `moveCancelPx`)
 *  - Blocco temporaneo dello scrolling orizzontale (touchmove non-passivo +
 *    blocco scrollLeft + soppressione contextmenu) per tutta la durata del drag
 *  - Soppressione automatica del `click` al rilascio dopo un drag riuscito
 *  - Riordino live degli elementi fratelli visibili lungo l'asse X
 *  - Eventuale zona "drop fuori" verso il basso (es. per nascondere voci mainbar)
 */

const DEFAULT_LONG_PRESS_MS = 450;
const DEFAULT_MOVE_CANCEL_PX = 10;

/**
 * Trova l'elemento fratello davanti al quale inserire l'elemento trascinato.
 * Funzione pura usabile anche nei test unitari.
 *
 * @param {number} clientX
 * @param {Array<{ el: HTMLElement, left: number, width: number }>} siblingRects
 * @returns {HTMLElement|null}
 */
export function findHorizontalInsertBefore(clientX, siblingRects) {
  for (let i = 0; i < siblingRects.length; i++) {
    const item = siblingRects[i];
    if (clientX < item.left + item.width / 2) {
      return item.el;
    }
  }
  return null;
}

/**
 * Individua il contenitore scorrevole orizzontale più vicino all'elemento.
 *
 * @param {HTMLElement} startEl
 * @returns {HTMLElement|null}
 */
function findHorizontalScrollContainer(startEl) {
  let node = startEl;
  while (node && node !== document.body && node !== document.documentElement) {
    if (typeof getComputedStyle === 'function') {
      try {
        const ox = getComputedStyle(node).overflowX;
        if (ox === 'auto' || ox === 'scroll') return node;
      } catch {}
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Collega il riordino drag & drop orizzontale con long-press a un contenitore.
 *
 * @param {object} options
 * @param {HTMLElement} options.container
 * @param {HTMLElement|null} [options.scrollContainer=null]
 * @param {string} options.itemSelector
 * @param {string} options.bodyDragClass
 * @param {number} [options.longPressMs=450]
 * @param {number} [options.moveCancelPx=10]
 * @param {number|null} [options.dropOutsideThresholdPx=null]
 * @param {boolean} [options.capturePointer=false]
 * @param {(el: HTMLElement) => boolean} [options.canDragItem]
 * @param {(el: HTMLElement) => boolean} [options.isItemVisible]
 * @param {(el: HTMLElement) => void} [options.onDragStart]
 * @param {(orderedEls: HTMLElement[]) => void} [options.onCommit]
 * @param {(el: HTMLElement) => void} [options.onDropOutside]
 * @returns {{ destroy: () => void }}
 */
export function createHorizontalLongPressReorder({
  container,
  scrollContainer = null,
  itemSelector,
  bodyDragClass,
  longPressMs = DEFAULT_LONG_PRESS_MS,
  moveCancelPx = DEFAULT_MOVE_CANCEL_PX,
  dropOutsideThresholdPx = null,
  capturePointer = false,
  canDragItem = null,
  isItemVisible = (el) => el.style.display !== 'none',
  onDragStart = null,
  onCommit = null,
  onDropOutside = null
}) {
  if (!container || !itemSelector) {
    return { destroy() {} };
  }

  const drag = {
    btn: null,
    pointerId: null,
    pointerType: null,
    startX: 0,
    startY: 0,
    pressTimer: null,
    isDragging: false,
    skipNextClick: false,
    outside: false,
    scrollEl: null,
    lockedScrollLeft: 0
  };

  function cancelPress() {
    if (drag.pressTimer !== null) {
      clearTimeout(drag.pressTimer);
      drag.pressTimer = null;
    }
  }

  function onLockedScroll() {
    if (!drag.isDragging || !drag.scrollEl) return;
    if (drag.scrollEl.scrollLeft !== drag.lockedScrollLeft) {
      drag.scrollEl.scrollLeft = drag.lockedScrollLeft;
    }
  }

  function lockScroll() {
    const el = scrollContainer || findHorizontalScrollContainer(container);
    if (!el) return;
    drag.scrollEl = el;
    drag.lockedScrollLeft = el.scrollLeft || 0;
    el.addEventListener('scroll', onLockedScroll, { passive: true });
  }

  function unlockScroll() {
    if (drag.scrollEl) {
      drag.scrollEl.removeEventListener('scroll', onLockedScroll);
      drag.scrollEl = null;
    }
    drag.lockedScrollLeft = 0;
  }

  function onTouchMove(e) {
    if (!drag.isDragging) return;
    if (e.cancelable !== false && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
  }

  function onContextMenu(e) {
    if (!drag.isDragging && drag.pressTimer === null) return;
    if (e.cancelable !== false && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
  }

  function detachDocListeners() {
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerup', onPointerUp);
    document.removeEventListener('pointercancel', onPointerUp);
    document.removeEventListener('touchmove', onTouchMove, { passive: false });
    document.removeEventListener('contextmenu', onContextMenu);
  }

  function enterDragMode(btn) {
    drag.isDragging = true;
    drag.skipNextClick = true;
    lockScroll();
    btn.classList.add('dragging');
    if (bodyDragClass) document.body.classList.add(bodyDragClass);
    if (capturePointer) {
      try { btn.setPointerCapture?.(drag.pointerId); } catch {}
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(15); } catch {}
    }
    onDragStart?.(btn);
  }

  function updateOrderAt(clientX) {
    const btn = drag.btn;
    if (!btn) return;

    const siblings = [...container.querySelectorAll(itemSelector)]
      .filter((el) => el !== btn && (!isItemVisible || isItemVisible(el)));

    const next = findHorizontalInsertBefore(
      clientX,
      siblings.map((el) => {
        const r = el.getBoundingClientRect();
        return { el, left: r.left, width: r.width };
      })
    );

    if (next) {
      container.insertBefore(btn, next);
    } else if (siblings.length > 0) {
      const last = siblings[siblings.length - 1];
      container.insertBefore(btn, last.nextSibling);
    }
  }

  function onPointerMove(e) {
    if (!drag.btn || e.pointerId !== drag.pointerId) return;

    if (!drag.isDragging) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > moveCancelPx) {
        cancelPress();
        detachDocListeners();
        drag.btn = null;
        drag.pointerId = null;
        drag.pointerType = null;
      }
      return;
    }

    if (e.cancelable !== false && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }

    if (typeof dropOutsideThresholdPx === 'number') {
      const rect = container.getBoundingClientRect();
      const isOutside = e.clientY > rect.bottom + dropOutsideThresholdPx;
      if (isOutside !== drag.outside) {
        drag.outside = isOutside;
        container.classList.toggle('drop-outside', isOutside);
        drag.btn.classList.toggle('will-hide', isOutside);
      }
      if (isOutside) return;
    }

    updateOrderAt(e.clientX);
  }

  function resetVisuals(btn, pointerId) {
    unlockScroll();
    if (capturePointer && btn && pointerId !== null) {
      try {
        if (btn.hasPointerCapture?.(pointerId)) btn.releasePointerCapture(pointerId);
      } catch {}
    }
    if (btn) btn.classList.remove('dragging', 'will-hide');
    if (bodyDragClass) document.body.classList.remove(bodyDragClass);
    container.classList.remove('drop-outside');
  }

  function onPointerUp(e) {
    if (!drag.btn || e.pointerId !== drag.pointerId) return;

    const btn = drag.btn;
    const wasDragging = drag.isDragging;
    const wasOutside = drag.outside;

    cancelPress();
    detachDocListeners();

    if (wasDragging) {
      resetVisuals(btn, e.pointerId);

      if (e.type !== 'pointercancel') {
        if (wasOutside) {
          onDropOutside?.(btn);
        } else {
          onCommit?.([...container.querySelectorAll(itemSelector)]);
        }
      }

      setTimeout(() => { drag.skipNextClick = false; }, 60);
    }

    drag.btn = null;
    drag.pointerId = null;
    drag.pointerType = null;
    drag.isDragging = false;
    drag.outside = false;
  }

  function onPointerDown(e) {
    const btn = e.target.closest(itemSelector);
    if (!btn || !container.contains(btn)) return;
    if (canDragItem && !canDragItem(btn)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    cancelPress();
    detachDocListeners();
    unlockScroll();

    drag.btn = btn;
    drag.pointerId = e.pointerId;
    drag.pointerType = e.pointerType || null;
    drag.startX = e.clientX;
    drag.startY = e.clientY;
    drag.isDragging = false;
    drag.skipNextClick = false;
    drag.outside = false;

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('contextmenu', onContextMenu);

    drag.pressTimer = setTimeout(() => {
      drag.pressTimer = null;
      enterDragMode(btn);
    }, longPressMs);
  }

  function onClickCapture(e) {
    if (drag.skipNextClick) {
      e.stopPropagation();
      e.preventDefault();
      drag.skipNextClick = false;
    }
  }

  // Registrato stabilmente su container così anche iOS WebKit riconosce il listener non-passivo fin da touchstart
  container.addEventListener('touchmove', onTouchMove, { passive: false });
  container.addEventListener('contextmenu', onContextMenu);
  container.addEventListener('click', onClickCapture, true);
  container.addEventListener('pointerdown', onPointerDown);

  return {
    destroy() {
      cancelPress();
      detachDocListeners();
      resetVisuals(drag.btn, drag.pointerId);
      drag.btn = null;
      drag.pointerId = null;
      drag.pointerType = null;
      drag.isDragging = false;
      drag.skipNextClick = false;
      drag.outside = false;
      container.removeEventListener('touchmove', onTouchMove, { passive: false });
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('click', onClickCapture, true);
      container.removeEventListener('pointerdown', onPointerDown);
    }
  };
}
