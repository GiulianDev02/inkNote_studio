import { getSettings, updateSettings } from '../../core/app-settings.js';
import { profileKey, profileOwner } from '../../core/profile-scope.js';
import { getSettingsCapabilities } from '../../settings/settings-modal.js';
import { state } from '../../core/state.js';
import {
  getActiveSymbolRenderPrefs, setActiveUserSymbolProfile
} from '../../../notebook/tools/shapes/shapes.js';
import { loadUserSymbolProfile, saveUserSymbolProfile, setUserSymbolRenderPrefs } from '../../../notebook/tools/shapes/user-symbol-profile.js';
import { deviceName, makeDeviceId, planRestore, platformLabel, snapshotSettings, validDeviceId } from './settings-profiles.js';

const identityKey = () => profileKey('inknote_device_v1');
const backupKey = () => profileKey('inknote_settings_undo_v1');

export function localDevice() {
  if (!profileOwner()) throw new Error('Accedi prima di sincronizzare.');
  const os = state.platform?.os || 'unknown';
  const stored = JSON.parse(localStorage.getItem(identityKey()) || 'null');
  if (stored && validDeviceId(stored.id)) return { id: stored.id, name: deviceName(stored.name), os };
  const id = makeDeviceId();
  return associateDevice({ id, name: platformLabel(os), os });
}

export function associateDevice({ id, name, os }) {
  if (!profileOwner() || !validDeviceId(id)) throw new Error('Dispositivo non valido.');
  const device = { id, name: deviceName(name), os };
  localStorage.setItem(identityKey(), JSON.stringify(device));
  return device;
}

export function currentPreferences() {
  return snapshotSettings(getSettings(), getActiveSymbolRenderPrefs());
}

export function hasSettingsBackup() {
  try { return !!localStorage.getItem(backupKey()); } catch { return false; }
}

function savePrefs(prefs) {
  const profile = setUserSymbolRenderPrefs(loadUserSymbolProfile({ requireStorage: true }), prefs);
  setActiveUserSymbolProfile(saveUserSymbolProfile(profile, { requireStorage: true }));
}

export function applyPreferences(selection, undo = false) {
  if (!profileOwner()) throw new Error('Sessione scaduta.');
  const key = backupKey();
  const previous = localStorage.getItem(key);
  if (undo) selection = JSON.parse(previous);
  if (!selection?.general && !selection?.device) throw new Error('Nessuna copia da ripristinare.');
  const { patch, renderPrefs, skipped } = planRestore(getSettings(), selection, getSettingsCapabilities());
  const current = currentPreferences();
  if (!undo) {
    localStorage.setItem(key, JSON.stringify({
      ...(selection.general ? { general: current.general } : {}),
      ...(selection.device ? { device: current.device } : {})
    }));
  }
  let prefsSaved = false;
  try {
    if (renderPrefs) {
      savePrefs(renderPrefs);
      prefsSaved = true;
    }
    updateSettings(patch, { requireStorage: true });
  } catch (error) {
    if (prefsSaved) savePrefs(current.general.renderPrefs);
    if (previous) localStorage.setItem(key, previous);
    else localStorage.removeItem(key);
    throw error;
  }
  if (undo) localStorage.removeItem(key);
  return skipped.length;
}
