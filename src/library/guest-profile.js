import { normalizeSettings, SETTINGS_STORAGE_KEY } from '../shared/core/app-settings.js';
import { profileKey, profileOwner } from '../shared/core/profile-scope.js';
import {
  USER_SYMBOL_PROFILE_STORAGE_KEY as SYMBOLS, USER_SYMBOL_PROFILE_VERSION,
  DEFAULT_SYMBOL_RENDER_PREFS, isDefaultSymbolRenderPrefs, sanitizeUserSymbolProfile
} from '../notebook/tools/shapes/user-symbol-profile.js';

function readObject(raw) {
  if (raw === null) return null;
  const obj = JSON.parse(raw);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Dati locali non validi.');
  return obj;
}

function readSymbols(raw) {
  const obj = readObject(raw);
  const clean = sanitizeUserSymbolProfile(obj);
  // Never remove unrecognized samples from the source or the destination.
  if (obj && ((obj.version != null && obj.version !== USER_SYMBOL_PROFILE_VERSION) ||
      Object.entries(obj.symbols || {}).some(([id, entry]) =>
        !clean.symbols[id] || clean.symbols[id].samples.length !== entry?.samples?.length))) {
    throw new Error('Profilo di grafia incompatibile.');
  }
  return clean;
}

function serializeSymbols(profile) {
  return !Object.keys(profile.symbols).length && isDefaultSymbolRenderPrefs(profile.renderPrefs)
    ? null : JSON.stringify(profile);
}

const SETTINGS = SETTINGS_STORAGE_KEY;

// Capture both revisions in memory only. Neither data nor symbol IDs go into
// the dismissal marker, telemetry, tab events or the cloud.
export function inspectGuestProfile(uid, storage = localStorage) {
  if (!uid || profileOwner() !== uid) throw new Error('Profilo cambiato.');
  const settingsKey = profileKey(SETTINGS);
  const symbolsKey = profileKey(SYMBOLS);
  const before = new Map([SETTINGS, SYMBOLS, settingsKey, symbolsKey].map(k => [k, storage.getItem(k)]));
  const guestSettings = readObject(before.get(SETTINGS));
  const guest = readSymbols(before.get(SYMBOLS));
  const account = readSymbols(before.get(symbolsKey));
  const hasPrefs = !isDefaultSymbolRenderPrefs(guest.renderPrefs);
  const ids = Object.keys(guest.symbols);
  const settings = !!guestSettings || hasPrefs;
  const settingsConflict = !!(guestSettings && before.get(settingsKey) !== null) ||
    (hasPrefs && !isDefaultSymbolRenderPrefs(account.renderPrefs));
  const overlaps = ids.filter(id => account.symbols[id]).length;

  function move({ preferences, handwriting, replace }) {
    const moveSettings = preferences && settings;
    const moveSamples = handwriting && ids.length > 0;
    if (!moveSettings && !moveSamples) return;
    if (!replace && ((moveSettings && settingsConflict) || (moveSamples && overlaps))) {
      throw new Error('Conferma la sostituzione dei dati esistenti.');
    }
    if (profileOwner() !== uid || [...before].some(([k, value]) => storage.getItem(k) !== value)) {
      throw new Error('I dati locali sono cambiati. Accedi di nuovo e riprova.');
    }

    const dest = new Map();
    const source = new Map();
    if (moveSettings && guestSettings) {
      const next = normalizeSettings(guestSettings);
      // The app theme remains shared on this installation, even after logout.
      const theme = storage.getItem('inknote_theme');
      if (['auto', 'light', 'dark'].includes(theme)) next.theme = theme;
      next.inkPipeline = { ...next.inkPipeline, disableVisualFilters: false };
      dest.set(settingsKey, JSON.stringify(next));
      source.set(SETTINGS, null);
    }
    if (moveSamples || (moveSettings && hasPrefs)) {
      const transferPrefs = moveSettings && hasPrefs;
      dest.set(symbolsKey, serializeSymbols({
        ...account,
        renderPrefs: transferPrefs ? guest.renderPrefs : account.renderPrefs,
        symbols: moveSamples ? { ...account.symbols, ...guest.symbols } : account.symbols
      }));
      source.set(SYMBOLS, serializeSymbols({
        ...guest,
        renderPrefs: transferPrefs ? DEFAULT_SYMBOL_RENDER_PREFS : guest.renderPrefs,
        symbols: moveSamples ? {} : guest.symbols
      }));
    }

    // Write every destination before clearing any guest key. Revert on quota errors.
    const written = [];
    const write = (k, value) => value === null ? storage.removeItem(k) : storage.setItem(k, value);
    try {
      for (const [k, value] of [...dest, ...source]) {
        write(k, value);
        written.push(k);
      }
    } catch (error) {
      for (const k of written.reverse()) write(k, before.get(k));
      throw error;
    }
  }

  return { settings, settingsConflict, symbolCount: ids.length, overlaps, move };
}

export function guestClaimSummary(library, profile, moved = {}) {
  const libraryKey = moved.library ? '' : library?.signature || '';
  const settings = !moved.preferences && profile?.settings;
  const handwriting = !moved.handwriting && profile?.symbolCount;
  const signature = libraryKey + (settings ? '|settings' : '') + (handwriting ? '|handwriting' : '');
  return { signature, hasGuestItems: !!signature };
}
