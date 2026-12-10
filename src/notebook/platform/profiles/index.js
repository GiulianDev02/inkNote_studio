/**
 * @module notebook/platform/profiles/index
 *
 * Registro e selettore centrale dei profili dispositivo (`desktop`, `ios`, `android`).
 * Selezionato allo startup tramite `state.platform.family` senza duplicare i motori.
 */

import { desktopProfile } from './desktop.js';
import { iosProfile } from './ios.js';
import { androidProfile } from './android.js';

const PROFILES = Object.freeze({
  desktop: desktopProfile,
  ios: iosProfile,
  android: androidProfile
});

let _activeProfile = desktopProfile;

/**
 * Normalizza un valore di piattaforma (stringa `'ios'|'android'|'desktop'`
 * oppure oggetto `state.platform`) nella chiave di profilo valida.
 */
export function resolveProfileFamily(familyOrPlatform) {
  const raw = (familyOrPlatform && typeof familyOrPlatform === 'object')
    ? familyOrPlatform.family
    : familyOrPlatform;
  if (raw === 'ios' || raw === 'android') return raw;
  return 'desktop';
}

/**
 * Restituisce il profilo associato alla famiglia richiesta (default `'desktop'`).
 */
export function getDeviceProfile(familyOrPlatform = 'desktop') {
  if (familyOrPlatform && typeof familyOrPlatform === 'object' && familyOrPlatform.stabilizer && familyOrPlatform.family) {
    return familyOrPlatform;
  }
  const key = resolveProfileFamily(familyOrPlatform);
  return PROFILES[key] || desktopProfile;
}

import {
  createPenCapabilityTracker,
  classifyPressureResolution,
  classifyDevicePerfTier,
  resolveStartupDevicePerfTier,
  getTierPipelineConfig,
  getAdaptiveDedupMinDistPx,
  mergeLocalCentroidPoint,
  getAdaptivePredictionDpr,
  getAdaptiveSegmentSteps,
  BASE_CSS_PX_PER_MM,
  getProfileBaselineDensityRatio,
  resolvePhysicalDisplayMetrics,
  resolveRelativePhysicalDensity
} from './capabilities.js';

let _startupPerfTier = resolveStartupDevicePerfTier();

/**
 * Inizializza il profilo attivo allo startup (e calcola una sola volta il tier dispositivo).
 */
export function initDeviceProfile(platformState) {
  _activeProfile = getDeviceProfile(platformState);
  _startupPerfTier = resolveStartupDevicePerfTier({
    deviceDpr: platformState?.dpr,
    family: _activeProfile.family
  });
  _penCapabilityTracker.getSnapshot({ force: true });
  return _activeProfile;
}

export function getStartupDevicePerfTier() {
  return _startupPerfTier;
}

/**
 * Restituisce l'ultimo profilo attivo inizializzato (o il fallback corrispondente
 * se passato `familyOrPlatform`).
 */
export function getActiveDeviceProfile(familyOrPlatform) {
  if (familyOrPlatform !== undefined && familyOrPlatform !== null) {
    return getDeviceProfile(familyOrPlatform);
  }
  return _activeProfile;
}

const _penCapabilityTracker = createPenCapabilityTracker({
  getPerfTier: () => _startupPerfTier
});

export function recordPenCapabilityEvent(e) {
  return _penCapabilityTracker.recordPointerEvent(e);
}

export function recordDisplayFrameInterval(dtMs) {
  _penCapabilityTracker.recordFrameInterval(dtMs);
}

export function getPenCapabilities(opts) {
  return _penCapabilityTracker.getSnapshot(opts);
}

export {
  desktopProfile,
  iosProfile,
  androidProfile,
  createPenCapabilityTracker,
  classifyPressureResolution,
  classifyDevicePerfTier,
  resolveStartupDevicePerfTier,
  getTierPipelineConfig,
  getAdaptiveDedupMinDistPx,
  mergeLocalCentroidPoint,
  getAdaptivePredictionDpr,
  getAdaptiveSegmentSteps,
  BASE_CSS_PX_PER_MM,
  getProfileBaselineDensityRatio,
  resolvePhysicalDisplayMetrics,
  resolveRelativePhysicalDensity
};
