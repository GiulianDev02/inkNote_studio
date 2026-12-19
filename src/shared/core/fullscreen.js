/**
 * @module core/fullscreen
 *
 * Gestione unificata dello stato Schermo Intero (Libreria + Editor):
 *  - Su app desktop Tauri (macOS/Windows/Linux) usa direttamente lo stato nativo
 *    della finestra OS tramite `desktop-bridge.js`, così il pulsante verde di macOS,
 *    il tasto ESC e i pulsanti dell'app condividono un'unica modalità fullscreen
 *    senza mai aprire un secondo livello HTML annidato.
 *  - Su browser/PWA usa la Fullscreen API nativa con fallback CSS `body.is-fullscreen`
 *    per ambienti che bloccano `requestFullscreen()` (es. iPadOS Safari / iFrame).
 */

import {
  isTauriRuntime,
  getTauriInvoke,
  getDesktopWindowFullscreen,
  setDesktopWindowFullscreen
} from '../platform/desktop-bridge.js';

const _DESKTOP_PENDING_GUARD_MS = 900;
const _DESKTOP_TRAILING_SYNC_MS = 480;
const _DESKTOP_SET_CONFIRM_MS = 650;

/**
 * Ritorna lo stato booleano effettivo dello schermo intero dato
 * lo stato nativo del documento/finestra e il fallback interno.
 */
export function resolveFullscreenState({ nativeFullscreen, fallbackActive }) {
  return !!(nativeFullscreen || fallbackActive);
}

/**
 * Calcola la transizione su `fullscreenchange`.
 * Se la Fullscreen API nativa era attiva ed è appena uscita (es. tasto ESC),
 * azzera anche il fallback in modo che entrambi i pulsanti si riallineino.
 */
export function reduceNativeFullscreenChange({ wasNativeActive, isNativeNow, fallbackActive }) {
  if (isNativeNow) {
    return { nativeActive: true, fallbackActive: false, isFullscreen: true };
  }
  if (wasNativeActive) {
    return { nativeActive: false, fallbackActive: false, isFullscreen: false };
  }
  return {
    nativeActive: false,
    fallbackActive: !!fallbackActive,
    isFullscreen: !!fallbackActive
  };
}

/**
 * Decide se un aggiornamento proveniente dalla finestra OS Tauri deve essere applicato
 * o ignorato temporaneamente durante l'animazione asincrona di macOS.
 */
export function reduceDesktopFullscreenSync({
  incomingActive,
  pendingTarget,
  pendingUntilMs,
  nowMs
}) {
  const active = !!incomingActive;
  if (pendingTarget !== null && nowMs < pendingUntilMs) {
    if (active === pendingTarget) {
      return {
        apply: true,
        active,
        clearPending: true
      };
    }
    return {
      apply: false,
      active: pendingTarget,
      clearPending: false
    };
  }
  return {
    apply: true,
    active,
    clearPending: true
  };
}

let _nativeActive = false;
let _desktopNativeActive = false;
let _fallbackActive = false;
let _initialized = false;
let _desktopSyncInitialized = false;
let _desktopPendingTarget = null;
let _desktopPendingUntil = 0;
let _desktopTrailingTimer = null;
const _listeners = new Set();

function _hasNativeElement() {
  if (typeof document === 'undefined') return false;
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

function _isDesktopManaged() {
  return isTauriRuntime() && typeof getTauriInvoke() === 'function';
}

export function isAppFullscreen() {
  return resolveFullscreenState({
    nativeFullscreen: _hasNativeElement() || _nativeActive || _desktopNativeActive,
    fallbackActive: _fallbackActive
  });
}

function _applyFullscreenToDOM(active) {
  if (typeof document === 'undefined') return;
  document.body?.classList.toggle('is-fullscreen', active);

  const libBtn = document.getElementById('libraryFullscreenBtn');
  if (libBtn) {
    libBtn.title = active ? 'Esci da schermo intero' : 'Schermo intero';
    libBtn.setAttribute('aria-label', active ? 'Esci da schermo intero' : 'Schermo intero');
    libBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const exp = document.getElementById('libFullscreenIconExpand');
    const red = document.getElementById('libFullscreenIconReduce');
    if (exp) exp.style.display = active ? 'none' : '';
    if (red) red.style.display = active ? '' : 'none';
  }
}

function _notify() {
  const active = isAppFullscreen();
  _applyFullscreenToDOM(active);
  for (const fn of _listeners) {
    try { fn(active); } catch (err) { console.error('[fullscreen] listener error:', err); }
  }
}

function _clearDesktopTrailingTimer() {
  if (_desktopTrailingTimer !== null) {
    clearTimeout(_desktopTrailingTimer);
    _desktopTrailingTimer = null;
  }
}

function _applyDesktopNativeState(incomingActive, { force = false } = {}) {
  const prev = isAppFullscreen();
  const next = force
    ? { apply: true, active: !!incomingActive, clearPending: true }
    : reduceDesktopFullscreenSync({
      incomingActive,
      pendingTarget: _desktopPendingTarget,
      pendingUntilMs: _desktopPendingUntil,
      nowMs: Date.now()
    });

  if (next.clearPending) {
    _desktopPendingTarget = null;
    _desktopPendingUntil = 0;
  }
  if (!next.apply) return;

  _desktopNativeActive = next.active;
  if (next.active) {
    _fallbackActive = false;
  } else if (!_hasNativeElement()) {
    _fallbackActive = false;
    _nativeActive = false;
  }

  const curr = isAppFullscreen();
  if (curr !== prev) {
    _notify();
  } else {
    _applyFullscreenToDOM(curr);
  }
}

function _syncDesktopFullscreenNow() {
  if (!_isDesktopManaged()) return Promise.resolve(null);
  return getDesktopWindowFullscreen()
    .then((active) => {
      if (active === null) return null;
      _applyDesktopNativeState(active);
      return active;
    })
    .catch(() => null);
}

function _scheduleDesktopFullscreenSync(delayMs = _DESKTOP_TRAILING_SYNC_MS) {
  if (!_isDesktopManaged()) return;
  _syncDesktopFullscreenNow();
  _clearDesktopTrailingTimer();
  _desktopTrailingTimer = setTimeout(() => {
    _desktopTrailingTimer = null;
    _syncDesktopFullscreenNow();
  }, delayMs);
}

function _exitHtmlFullscreenIfActive() {
  if (typeof document === 'undefined' || !_hasNativeElement()) return;
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (typeof exit !== 'function') return;
  try {
    const res = exit.call(document);
    if (res && typeof res.then === 'function') {
      res.then(() => {
        _nativeActive = _hasNativeElement();
        _notify();
      }).catch(() => {
        _nativeActive = _hasNativeElement();
        _notify();
      });
    } else {
      _nativeActive = _hasNativeElement();
    }
  } catch {
    _nativeActive = _hasNativeElement();
  }
}

function _initDesktopFullscreenBridge() {
  if (_desktopSyncInitialized || !_isDesktopManaged() || typeof window === 'undefined') return;
  _desktopSyncInitialized = true;

  window.__INKNOTE_ON_NATIVE_FULLSCREEN__ = (active) => {
    _applyDesktopNativeState(Boolean(active));
  };

  window.addEventListener('resize', () => _scheduleDesktopFullscreenSync());
  window.addEventListener('focus', () => _scheduleDesktopFullscreenSync(200));
  _syncDesktopFullscreenNow();
}

export function onAppFullscreenChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

export function initAppFullscreenSync() {
  if (typeof document === 'undefined') return;

  if (!_initialized) {
    _initialized = true;
    const handleNativeChange = () => {
      const isNativeNow = _hasNativeElement();
      const next = reduceNativeFullscreenChange({
        wasNativeActive: _nativeActive,
        isNativeNow,
        fallbackActive: _fallbackActive
      });
      _nativeActive = next.nativeActive;
      _fallbackActive = next.fallbackActive;
      _notify();
    };

    document.addEventListener('fullscreenchange', handleNativeChange);
    document.addEventListener('webkitfullscreenchange', handleNativeChange);
  }

  _initDesktopFullscreenBridge();
  _applyFullscreenToDOM(isAppFullscreen());
}

export function setAppFullscreen(targetActive) {
  const want = !!targetActive;

  // In Tauri desktop (macOS/Windows/Linux) usa la finestra OS nativa come unica fonte di verità.
  if (_isDesktopManaged()) {
    _initDesktopFullscreenBridge();
    _fallbackActive = false;
    _desktopPendingTarget = want;
    _desktopPendingUntil = Date.now() + _DESKTOP_PENDING_GUARD_MS;
    _desktopNativeActive = want;

    if (!want && _hasNativeElement()) {
      _exitHtmlFullscreenIfActive();
    }
    _notify();

    setDesktopWindowFullscreen(want)
      .then((res) => {
        if (!res?.handled) {
          _desktopPendingTarget = null;
          _desktopPendingUntil = 0;
          _desktopNativeActive = false;
          _notify();
          return;
        }
        _scheduleDesktopFullscreenSync(_DESKTOP_SET_CONFIRM_MS);
      })
      .catch(() => {
        _desktopPendingTarget = null;
        _desktopPendingUntil = 0;
        _syncDesktopFullscreenNow().then((actual) => {
          if (actual === null) {
            _applyDesktopNativeState(false, { force: true });
          }
        });
      });

    return want;
  }

  const el = typeof document !== 'undefined' ? document.documentElement : null;

  if (want) {
    _fallbackActive = true;
    _notify();

    if (el) {
      const req = el.requestFullscreen || el.webkitRequestFullscreen;
      if (typeof req === 'function' && !_hasNativeElement()) {
        try {
          const res = req.call(el);
          if (res && typeof res.then === 'function') {
            res.then(() => {
              _nativeActive = _hasNativeElement();
              if (_nativeActive) _fallbackActive = false;
              _notify();
            }).catch(() => {
              // Fallback CSS resta attivo
            });
          }
        } catch {
          // Fallback CSS resta attivo
        }
      }
    }
    return true;
  }

  _fallbackActive = false;
  const hasNativeEl = _hasNativeElement();
  const wasNative = hasNativeEl || _nativeActive;

  if (wasNative && typeof document !== 'undefined') {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exit === 'function') {
      if (!hasNativeEl) {
        _nativeActive = false;
        _notify();
      }
      try {
        const res = exit.call(document);
        if (res && typeof res.then === 'function') {
          res.then(() => {
            _nativeActive = _hasNativeElement();
            _notify();
          }).catch(() => {
            _nativeActive = _hasNativeElement();
            _notify();
          });
        } else if (hasNativeEl) {
          _nativeActive = _hasNativeElement();
          _notify();
        }
      } catch {
        _nativeActive = _hasNativeElement();
        _notify();
      }
      return isAppFullscreen();
    }
  }

  _nativeActive = false;
  _notify();
  return false;
}

export function toggleAppFullscreen() {
  return setAppFullscreen(!isAppFullscreen());
}

/**
 * Reset interno usato esclusivamente dai test unitari.
 */
export function _resetFullscreenStateForTests() {
  _clearDesktopTrailingTimer();
  _nativeActive = false;
  _desktopNativeActive = false;
  _fallbackActive = false;
  _initialized = false;
  _desktopSyncInitialized = false;
  _desktopPendingTarget = null;
  _desktopPendingUntil = 0;
  _listeners.clear();
}
