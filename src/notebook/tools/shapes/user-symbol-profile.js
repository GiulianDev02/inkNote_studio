/**
 * @module notebook/tools/shapes/user-symbol-profile
 *
 * Profilo locale e privato di calibrazione calligrafica personale per le
 * 10 cifre, le 17 lettere greche e i 12 simboli matematici (inclusa `⇒` in matematica multi-tratto).
 *
 * Modulo puro (zero DOM / zero store globale), sicuro anche nel Web Worker.
 * I campioni restano salvati solo in `localStorage` sul dispositivo corrente.
 */

import { profileKey } from '../../../shared/core/profile-scope.js';

export const USER_SYMBOL_PROFILE_VERSION = 1;
export const USER_SYMBOL_PROFILE_STORAGE_KEY = 'inknote_user_symbol_profile_v1';
export const MAX_SAMPLES_PER_SYMBOL = 4;
export const MAX_DIGIT_SAMPLES = 10;
export const MAX_STROKES_PER_SAMPLE = 3;
export const SAMPLE_POINTS_PER_STROKE = 32;

export const SYMBOL_OUTPUT_MODES = Object.freeze(['text', 'vector']);
export const SYMBOL_FONT_FAMILIES = Object.freeze(['serif', 'sans', 'mono', 'hand']);
export const DEFAULT_SYMBOL_RENDER_PREFS = Object.freeze({
  outputMode: 'text',
  fontFamily: 'serif'
});

function _sanitizeRenderPrefs(raw) {
  const outputMode = raw?.outputMode === 'vector' ? 'vector' : 'text';
  const fontFamily = SYMBOL_FONT_FAMILIES.includes(raw?.fontFamily)
    ? raw.fontFamily
    : DEFAULT_SYMBOL_RENDER_PREFS.fontFamily;
  return { outputMode, fontFamily };
}

export function isDefaultSymbolRenderPrefs(prefs) {
  const clean = _sanitizeRenderPrefs(prefs);
  return clean.outputMode === DEFAULT_SYMBOL_RENDER_PREFS.outputMode &&
    clean.fontFamily === DEFAULT_SYMBOL_RENDER_PREFS.fontFamily;
}

export function getUserSymbolRenderPrefs(profile) {
  return _sanitizeRenderPrefs(profile?.renderPrefs);
}

/**
 * Catalogo completo dei 39 simboli calibrabili (10 cifre + 17 greci + 12 matematici).
 * `builtInIds` elenca gli ID emessi dai riconoscitori integrati da saltare quando
 * l'utente imposta il simbolo in modalità `replace`.
 */
export const USER_CALIBRATABLE_SYMBOLS = Object.freeze([
  // --- Lettere greche (17) ---
  { id: 'alpha', symbol: 'α', label: 'Alfa', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['alpha'], hint: 'Un tratto ad ansa incrociata' },
  { id: 'beta', symbol: 'β', label: 'Beta', category: 'greek', defaultMaxStrokes: 2, builtInIds: ['beta', 'beta_2stroke'], hint: '1 tratto oppure asta + doppia curva' },
  { id: 'gamma', symbol: 'γ', label: 'Gamma', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['gamma'], hint: 'Un tratto ad occhiello basso' },
  { id: 'deltaLower', symbol: 'δ', label: 'Delta', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['deltaLower'], hint: 'Un tratto a goccia con coda alta' },
  { id: 'epsilon', symbol: 'ε', label: 'Epsilon', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['epsilon'], hint: 'Un tratto a doppia curva verso sinistra' },
  { id: 'zeta', symbol: 'ζ', label: 'Zeta', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['zeta'], hint: 'Un tratto a ricciolo verticale' },
  { id: 'theta', symbol: 'θ', label: 'Theta', category: 'greek', defaultMaxStrokes: 2, builtInIds: ['theta', 'theta_2stroke'], hint: '1 tratto oppure ovale + taglio' },
  { id: 'lambda', symbol: 'λ', label: 'Lambda', category: 'greek', defaultMaxStrokes: 2, builtInIds: ['lambda', 'lambda_2stroke'], hint: '1 o 2 tratti diagonali' },
  { id: 'mu', symbol: 'μ', label: 'Mu', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['mu'], hint: 'Un tratto con coda sinistra e U' },
  { id: 'pi', symbol: 'π', label: 'Pi greco', category: 'greek', defaultMaxStrokes: 3, builtInIds: ['pi', 'pi_3stroke'], hint: '1 tratto oppure fino a 3 tratti' },
  { id: 'sigmaLower', symbol: 'σ', label: 'Sigma', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['sigmaLower'], hint: 'Un tratto ad anello con cappello' },
  { id: 'phi', symbol: 'φ', label: 'Phi', category: 'greek', defaultMaxStrokes: 2, builtInIds: ['phi', 'phi_2stroke'], hint: '1 tratto oppure ovale + asta' },
  { id: 'psi', symbol: 'ψ', label: 'Psi', category: 'greek', defaultMaxStrokes: 2, builtInIds: ['psi', 'psi_2stroke'], hint: '1 tratto oppure U + asta' },
  { id: 'omegaLower', symbol: 'ω', label: 'Omega min.', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['omegaLower'], hint: 'Un tratto a doppia conca' },
  { id: 'delta_upper', symbol: 'Δ', label: 'Delta maiusc.', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['delta_upper'], hint: 'Triangolo tracciato in un tratto' },
  { id: 'sigmaUpper', symbol: 'Σ', label: 'Sigma maiusc.', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['greek_sigma_upper', 'summation'], hint: 'Un tratto a zig-zag angolare' },
  { id: 'omegaUpper', symbol: 'Ω', label: 'Omega maiusc.', category: 'greek', defaultMaxStrokes: 1, builtInIds: ['omegaUpper'], hint: 'Un tratto a ferro di cavallo con piedini' },

  // --- Simboli matematici (12, inclusa ⇒ multi-tratto) ---
  { id: 'paren_left', symbol: '(', label: 'Parentesi (', category: 'math', defaultMaxStrokes: 1, builtInIds: ['paren_left'], hint: 'Arco curvo aperto a destra' },
  { id: 'paren_right', symbol: ')', label: 'Parentesi )', category: 'math', defaultMaxStrokes: 1, builtInIds: ['paren_right'], hint: 'Arco curvo aperto a sinistra' },
  { id: 'bracket_left', symbol: '[', label: 'Quadra [', category: 'math', defaultMaxStrokes: 1, builtInIds: ['bracket_left'], hint: 'C squadrata aperta a destra' },
  { id: 'bracket_right', symbol: ']', label: 'Quadra ]', category: 'math', defaultMaxStrokes: 1, builtInIds: ['bracket_right'], hint: 'C squadrata aperta a sinistra' },
  { id: 'brace_left', symbol: '{', label: 'Graffa {', category: 'math', defaultMaxStrokes: 1, builtInIds: ['brace_left'], hint: 'Curva con punta centrale a sinistra' },
  { id: 'brace_right', symbol: '}', label: 'Graffa }', category: 'math', defaultMaxStrokes: 1, builtInIds: ['brace_right'], hint: 'Curva con punta centrale a destra' },
  { id: 'summation', symbol: '∑', label: 'Sommatoria', category: 'math', defaultMaxStrokes: 1, builtInIds: ['summation'], hint: 'Un tratto a zig-zag angolare' },
  { id: 'integral', symbol: '∫', label: 'Integrale', category: 'math', defaultMaxStrokes: 1, builtInIds: ['integral'], hint: 'Curva a S verticale allungata' },
  { id: 'equals_2stroke', symbol: '=', label: 'Uguale', category: 'math', defaultMaxStrokes: 2, builtInIds: ['equals_2stroke'], hint: 'Due barrette orizzontali parallele' },
  { id: 'not_equal_3stroke', symbol: '≠', label: 'Diverso', category: 'math', defaultMaxStrokes: 3, builtInIds: ['not_equal_3stroke'], hint: 'Due barrette + taglio diagonale' },
  { id: 'approx_2stroke', symbol: '≈', label: 'Circa uguale', category: 'math', defaultMaxStrokes: 2, builtInIds: ['approx_2stroke'], hint: 'Due onde orizzontali sovrapposte' },
  { id: 'implication_arrow', symbol: '⇒', label: 'Conseguenza', category: 'math', defaultMaxStrokes: 3, builtInIds: ['implication_arrow'], hint: 'Due barrette parallele + punta >' },

  // --- Numeri (10) ---
  { id: 'digit_0', symbol: '0', label: 'Zero (0)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_0'], hint: 'Ovale chiuso verticale' },
  { id: 'digit_1', symbol: '1', label: 'Uno (1)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_1'], hint: 'Asta con baffetto diagonale in alto' },
  { id: 'digit_2', symbol: '2', label: 'Due (2)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_2'], hint: 'Arco in alto, diagonale e base dritta' },
  { id: 'digit_3', symbol: '3', label: 'Tre (3)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_3'], hint: 'Doppia curva aperta a sinistra' },
  { id: 'digit_4', symbol: '4', label: 'Quattro (4)', category: 'number', defaultMaxStrokes: 2, builtInIds: ['digit_4', 'digit_4_2stroke'], hint: '1 tratto oppure angolo L + asta verticale' },
  { id: 'digit_5', symbol: '5', label: 'Cinque (5)', category: 'number', defaultMaxStrokes: 2, builtInIds: ['digit_5', 'digit_5_2stroke'], hint: '1 tratto oppure corpo curvo + trattino in alto' },
  { id: 'digit_6', symbol: '6', label: 'Sei (6)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_6'], hint: 'Curva discendente con occhiello in basso' },
  { id: 'digit_7', symbol: '7', label: 'Sette (7)', category: 'number', defaultMaxStrokes: 2, builtInIds: ['digit_7', 'digit_7_2stroke'], hint: '1 tratto oppure con trattino centrale' },
  { id: 'digit_8', symbol: '8', label: 'Otto (8)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_8'], hint: 'Doppio occhiello incrociato al centro' },
  { id: 'digit_9', symbol: '9', label: 'Nove (9)', category: 'number', defaultMaxStrokes: 1, builtInIds: ['digit_9'], hint: 'Occhiello in alto + asta discendente' }
]);

const _SYMBOL_BY_ID = new Map(USER_CALIBRATABLE_SYMBOLS.map((item) => [item.id, item]));

export function getCalibratableSymbolMeta(symbolId) {
  return _SYMBOL_BY_ID.get(symbolId) || null;
}

export function maxSamplesForSymbol(id) {
  return getCalibratableSymbolMeta(id)?.category === 'number' ? MAX_DIGIT_SAMPLES : MAX_SAMPLES_PER_SYMBOL;
}

// Advisory only. Similar variants can still represent the user's natural style.
export function isSimilarDigitSample(profile, id, paths) {
  const samples = profile?.symbols?.[id]?.samples;
  if (!samples?.length || getCalibratableSymbolMeta(id)?.category !== 'number') return false;
  const probe = normalizeUserSymbolSample(paths);
  return !!probe && samples.some(s => _compareFlatStrokeSets(probe.strokes, s.strokes) < 0.035);
}

export function createEmptyUserSymbolProfile() {
  return {
    version: USER_SYMBOL_PROFILE_VERSION,
    renderPrefs: { ...DEFAULT_SYMBOL_RENDER_PREFS },
    symbols: {}
  };
}

function _computeBBox(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w: maxX - minX,
    h: maxY - minY
  };
}

function _computeCombinedBBox(strokeList) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let s = 0; s < strokeList.length; s++) {
    const pts = strokeList[s];
    if (!Array.isArray(pts)) continue;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w: maxX - minX,
    h: maxY - minY
  };
}

function _resampleStrokeXY(rawPts, n = SAMPLE_POINTS_PER_STROKE) {
  const valid = [];
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      if (valid.length === 0 || Math.hypot(p.x - valid[valid.length - 1].x, p.y - valid[valid.length - 1].y) > 1e-4) {
        valid.push({ x: p.x, y: p.y });
      }
    }
  }
  if (valid.length === 0) return [];
  if (valid.length === 1) {
    return Array.from({ length: n }, () => ({ x: valid[0].x, y: valid[0].y }));
  }

  let totalLen = 0;
  const cum = new Float64Array(valid.length);
  for (let i = 1; i < valid.length; i++) {
    totalLen += Math.hypot(valid[i].x - valid[i - 1].x, valid[i].y - valid[i - 1].y);
    cum[i] = totalLen;
  }
  if (totalLen <= 1e-5) {
    return Array.from({ length: n }, () => ({ x: valid[0].x, y: valid[0].y }));
  }

  const out = new Array(n);
  out[0] = { x: valid[0].x, y: valid[0].y };
  let seg = 1;
  for (let i = 1; i < n - 1; i++) {
    const target = (i / (n - 1)) * totalLen;
    while (seg < valid.length - 1 && cum[seg] < target) seg++;
    const prevLen = cum[seg - 1];
    const segLen = Math.max(1e-6, cum[seg] - prevLen);
    const t = Math.max(0, Math.min(1, (target - prevLen) / segLen));
    out[i] = {
      x: valid[seg - 1].x + (valid[seg].x - valid[seg - 1].x) * t,
      y: valid[seg - 1].y + (valid[seg].y - valid[seg - 1].y) * t
    };
  }
  out[n - 1] = { x: valid[valid.length - 1].x, y: valid[valid.length - 1].y };
  return out;
}

function _round4(v) {
  return Math.round(v * 10000) / 10000;
}

/**
 * Normalizza un campione (1–3 tratti) in coordinate isotrope centrate nel riquadro [0..1]
 * del simbolo completo (mantenendo le proporzioni reali per distinguere `|` da `(`, `β` da `π`, ecc.).
 */
export function normalizeUserSymbolSample(strokeList) {
  if (!Array.isArray(strokeList)) return null;
  const cleanStrokes = strokeList
    .filter((pts) => Array.isArray(pts) && pts.length >= 2)
    .slice(0, MAX_STROKES_PER_SAMPLE);
  if (cleanStrokes.length === 0) return null;

  const box = _computeCombinedBBox(cleanStrokes);
  if (!box) return null;
  const maxDim = Math.max(box.w, box.h, 1e-4);
  const diag = Math.hypot(box.w, box.h);
  if (diag < 8) return null;

  const aspectWH = _round4(Math.max(0.05, Math.min(20, box.w / Math.max(box.h, maxDim * 0.06))));
  const cx = (box.minX + box.maxX) * 0.5;
  const cy = (box.minY + box.maxY) * 0.5;

  const strokes = normalizedStrokes(cleanStrokes, cx, cy, maxDim);
  return { strokeCount: strokes.length, aspectWH, strokes, createdAt: Date.now() };
}

// The persisted 32-point representation also feeds the network at inference.
export function normalizedStrokes(paths, cx, cy, maxDim) {
  return paths.map((raw) => {
    const resampled = _resampleStrokeXY(raw, SAMPLE_POINTS_PER_STROKE);
    const flat = new Array(resampled.length * 2);
    for (let i = 0; i < resampled.length; i++) {
      flat[i * 2] = _round4((resampled[i].x - cx) / maxDim);
      flat[i * 2 + 1] = _round4((resampled[i].y - cy) / maxDim);
    }
    return flat;
  });
}

function _sanitizeSample(sample) {
  if (!sample || !Array.isArray(sample.strokes)) return null;
  const strokeCount = sample.strokes.length;
  if (strokeCount < 1 || strokeCount > MAX_STROKES_PER_SAMPLE) return null;
  const cleanStrokes = [];
  for (let s = 0; s < strokeCount; s++) {
    const arr = sample.strokes[s];
    if (!Array.isArray(arr) || arr.length < 4 || arr.length % 2 !== 0) return null;
    if (arr.length !== SAMPLE_POINTS_PER_STROKE * 2) return null;
    const nums = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const v = Number(arr[i]);
      if (!Number.isFinite(v) || Math.abs(v) > 4) return null;
      nums[i] = _round4(v);
    }
    cleanStrokes.push(nums);
  }
  const aspectWH = Number(sample.aspectWH);
  if (!Number.isFinite(aspectWH) || aspectWH <= 0) return null;
  return {
    strokeCount: cleanStrokes.length,
    aspectWH: _round4(Math.max(0.05, Math.min(20, aspectWH))),
    strokes: cleanStrokes,
    createdAt: Number.isFinite(sample.createdAt) ? sample.createdAt : 0
  };
}

export function sanitizeUserSymbolProfile(raw) {
  const out = createEmptyUserSymbolProfile();
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  out.renderPrefs = _sanitizeRenderPrefs(raw.renderPrefs);
  if (!raw.symbols || typeof raw.symbols !== 'object') {
    return out;
  }
  for (const [id, entry] of Object.entries(raw.symbols)) {
    if (!_SYMBOL_BY_ID.has(id) || !entry || typeof entry !== 'object') continue;
    const mode = entry.mode === 'replace' ? 'replace' : 'add';
    const rawSamples = Array.isArray(entry.samples) ? entry.samples : [];
    const samples = [];
    for (let i = 0; i < rawSamples.length && samples.length < maxSamplesForSymbol(id); i++) {
      const clean = _sanitizeSample(rawSamples[i]);
      if (clean) samples.push(clean);
    }
    if (samples.length > 0) {
      out.symbols[id] = { mode, samples };
    } else if (mode === 'replace') {
      // Mantiene eventuale disattivazione solo se esistono campioni;
      // senza campioni non ha senso lasciare un simbolo "sostituito" vuoto.
      continue;
    }
  }
  return out;
}

export function setUserSymbolRenderPrefs(profile, patch = {}) {
  const next = sanitizeUserSymbolProfile(profile);
  next.renderPrefs = _sanitizeRenderPrefs({
    ...next.renderPrefs,
    ...(patch && typeof patch === 'object' ? patch : {})
  });
  return next;
}

export function upsertUserSymbolSample(profile, symbolId, strokeList, preferredMode = null) {
  const meta = getCalibratableSymbolMeta(symbolId);
  if (!meta) return sanitizeUserSymbolProfile(profile);
  const sample = normalizeUserSymbolSample(strokeList);
  if (!sample) return sanitizeUserSymbolProfile(profile);

  const next = sanitizeUserSymbolProfile(profile);
  const prev = next.symbols[symbolId];
  const mode = preferredMode === 'replace' || preferredMode === 'add'
    ? preferredMode
    : (prev?.mode === 'replace' ? 'replace' : 'add');
  const samples = prev ? [...prev.samples] : [];
  if (samples.length >= maxSamplesForSymbol(symbolId)) {
    samples.shift();
  }
  samples.push(sample);
  next.symbols[symbolId] = { mode, samples };
  return next;
}

export function setUserSymbolMode(profile, symbolId, mode) {
  const next = sanitizeUserSymbolProfile(profile);
  const entry = next.symbols[symbolId];
  if (!entry) return next;
  entry.mode = mode === 'replace' ? 'replace' : 'add';
  return next;
}

export function removeUserSymbolSample(profile, symbolId, sampleIndex) {
  const next = sanitizeUserSymbolProfile(profile);
  const entry = next.symbols[symbolId];
  if (!entry) return next;
  if (sampleIndex < 0 || sampleIndex >= entry.samples.length) return next;
  entry.samples.splice(sampleIndex, 1);
  if (entry.samples.length === 0) {
    delete next.symbols[symbolId];
  }
  return next;
}

export function removeUserSymbol(profile, symbolId) {
  const next = sanitizeUserSymbolProfile(profile);
  delete next.symbols[symbolId];
  return next;
}

export function countCalibratedSymbols(profile) {
  if (!profile || !profile.symbols) return 0;
  let count = 0;
  for (const [id, entry] of Object.entries(profile.symbols)) {
    if (_SYMBOL_BY_ID.has(id) && Array.isArray(entry?.samples) && entry.samples.length > 0) {
      count += 1;
    }
  }
  return count;
}

export function getDisabledBuiltInSymbolIds(profile, { allowMath = true, allowGreek = true, allowNumbers = false } = {}) {
  const disabled = new Set();
  if (!profile || !profile.symbols) return disabled;
  for (const [id, entry] of Object.entries(profile.symbols)) {
    const meta = _SYMBOL_BY_ID.get(id);
    if (!meta || !entry || entry.mode !== 'replace') continue;
    if (!Array.isArray(entry.samples) || entry.samples.length === 0) continue;
    if (meta.category === 'math' && !allowMath) continue;
    if (meta.category === 'greek' && !allowGreek) continue;
    if (meta.category === 'number' && !allowNumbers) continue;
    for (const bid of meta.builtInIds) {
      disabled.add(bid);
    }
  }
  return disabled;
}

export function hasActiveCalibratedSymbols(profile, { allowMath = true, allowGreek = true, allowNumbers = false } = {}) {
  if (!profile || !profile.symbols) return false;
  for (const [id, entry] of Object.entries(profile.symbols)) {
    const meta = _SYMBOL_BY_ID.get(id);
    if (!meta || !Array.isArray(entry?.samples) || entry.samples.length === 0) continue;
    if (meta.category === 'math' && !allowMath) continue;
    if (meta.category === 'greek' && !allowGreek) continue;
    if (meta.category === 'number' && !allowNumbers) continue;
    return true;
  }
  return false;
}

export function hasActiveMultiStrokeCalibrated(profile, { allowMath = true, allowGreek = true, allowNumbers = false } = {}) {
  if (!profile || !profile.symbols) return false;
  for (const [id, entry] of Object.entries(profile.symbols)) {
    const meta = _SYMBOL_BY_ID.get(id);
    if (!meta || !Array.isArray(entry?.samples) || entry.samples.length === 0) continue;
    if (meta.category === 'math' && !allowMath) continue;
    if (meta.category === 'greek' && !allowGreek) continue;
    if (meta.category === 'number' && !allowNumbers) continue;
    for (let i = 0; i < entry.samples.length; i++) {
      if ((entry.samples[i]?.strokeCount || 1) >= 2) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------
// Matching rapido multi-tratto (distanza sequenziale bidirezionale
// con scarto immediato su numero tratti e proporzioni)
// ------------------------------------------------------------

function _pairStrokeDistance(flatA, flatB) {
  const n = SAMPLE_POINTS_PER_STROKE;
  let sumFwd = 0;
  let sumRev = 0;
  for (let i = 0; i < n; i++) {
    const ax = flatA[i * 2];
    const ay = flatA[i * 2 + 1];
    const bx = flatB[i * 2];
    const by = flatB[i * 2 + 1];
    const dx1 = ax - bx;
    const dy1 = ay - by;
    sumFwd += dx1 * dx1 + dy1 * dy1;

    const r = n - 1 - i;
    const rbx = flatB[r * 2];
    const rby = flatB[r * 2 + 1];
    const dx2 = ax - rbx;
    const dy2 = ay - rby;
    sumRev += dx2 * dx2 + dy2 * dy2;
  }
  const mseFwd = sumFwd / n;
  const mseRev = sumRev / n;
  // Lieve preferenza alla stessa direzione di scrittura, senza penalizzare eccessivamente l'inverso.
  return Math.min(Math.sqrt(mseFwd), Math.sqrt(mseRev) * 1.08);
}

// Compare a tall, single-stroke bracket in the frame of its endpoints.
// Narrow signs can have similar height-normalized distances even when
// their horizontal profiles differ. Keep that difference measurable.
function bracketFrame(flat) {
  const end = flat.length - 2;
  const first = flat[1] < flat[end + 1] ? 0 : end;
  const x = flat[first], y = flat[first + 1];
  const dx = flat[end - first] - x, dy = flat[end - first + 1] - y;
  const norm = dx * dx + dy * dy;
  if (norm < 0.45 || Math.abs(dx) > dy * 0.55) return null;
  const out = new Float32Array(flat.length);
  for (let i = 0; i <= end; i += 2) {
    const j = first ? end - i : i;
    const px = flat[j] - x, py = flat[j + 1] - y;
    out[i] = (px * dy - py * dx) / norm * 1.5;
    out[i + 1] = (px * dx + py * dy) / norm;
  }
  return out;
}

// Only immutable saved samples are cached. Profile edits replace the
// sample arrays and make the old entries collectible.
const bracketFrames = new WeakMap();
function exampleFrame(flat) {
  if (!bracketFrames.has(flat)) bracketFrames.set(flat, bracketFrame(flat));
  return bracketFrames.get(flat);
}

function _compareFlatStrokeSets(probeFlatStrokes, sampleStrokes) {
  const count = sampleStrokes.length;
  if (probeFlatStrokes.length !== count) return Infinity;
  if (count === 1) {
    return _pairStrokeDistance(probeFlatStrokes[0], sampleStrokes[0]);
  }
  if (count === 2) {
    const dOrder = (_pairStrokeDistance(probeFlatStrokes[0], sampleStrokes[0]) +
      _pairStrokeDistance(probeFlatStrokes[1], sampleStrokes[1])) * 0.5;
    const dSwap = (_pairStrokeDistance(probeFlatStrokes[0], sampleStrokes[1]) +
      _pairStrokeDistance(probeFlatStrokes[1], sampleStrokes[0])) * 0.5 + 0.015;
    return Math.min(dOrder, dSwap);
  }
  // 3 tratti: confronto nell'ordine registrato oppure best greedy assignment per chi inverte l'ordine.
  let ordered = 0;
  for (let i = 0; i < 3; i++) {
    ordered += _pairStrokeDistance(probeFlatStrokes[i], sampleStrokes[i]);
  }
  ordered /= 3;
  const perms = [
    [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]
  ];
  let best = ordered;
  for (let p = 0; p < perms.length; p++) {
    const perm = perms[p];
    const d = (_pairStrokeDistance(probeFlatStrokes[0], sampleStrokes[perm[0]]) +
      _pairStrokeDistance(probeFlatStrokes[1], sampleStrokes[perm[1]]) +
      _pairStrokeDistance(probeFlatStrokes[2], sampleStrokes[perm[2]])) / 3 + 0.02;
    if (d < best) best = d;
  }
  return best;
}

function _buildNormalizedProbe(strokeList) {
  const box = _computeCombinedBBox(strokeList);
  if (!box) return null;
  const maxDim = Math.max(box.w, box.h, 1e-4);
  const aspectWH = Math.max(0.05, Math.min(20, box.w / Math.max(box.h, maxDim * 0.06)));
  const cx = (box.minX + box.maxX) * 0.5;
  const cy = (box.minY + box.maxY) * 0.5;
  const flatStrokes = strokeList.map((raw) => {
    const resampled = _resampleStrokeXY(raw, SAMPLE_POINTS_PER_STROKE);
    const flat = new Float32Array(resampled.length * 2);
    for (let i = 0; i < resampled.length; i++) {
      flat[i * 2] = (resampled[i].x - cx) / maxDim;
      flat[i * 2 + 1] = (resampled[i].y - cy) / maxDim;
    }
    return flat;
  });
  return { box, maxDim, aspectWH, flatStrokes };
}

function _areBBoxesClose(a, b, pad) {
  return (
    a.maxX >= b.minX - pad &&
    a.minX <= b.maxX + pad &&
    a.maxY >= b.minY - pad &&
    a.minY <= b.maxY + pad
  );
}

/**
 * Confronta lo stroke appena tracciato (e gli eventuali ultimi 1–2 tratti vicini)
 * con tutti i campioni calibrati delle categorie attive.
 *
 * Ritorna `{ id, symbol, label, category, icon, score, bbox, matchedCandidateIndices }`
 * oppure `null`.
 */
export function matchUserSymbolProfile(newPts, candidates, profile, {
  allowMath = true,
  allowGreek = true,
  allowNumbers = false,
  physScale = 1.0,
  bracketPoints = null,
  requiredStrokeCount = 0,
  ambiguityMargin = 0,
  singleStrokeThreshold = 0.145,
  multiStrokeThreshold = 0.165
} = {}) {
  if (!profile || !profile.symbols || !Array.isArray(newPts) || newPts.length < 3) {
    return null;
  }
  if (!allowMath && !allowGreek && !allowNumbers) return null;

  const entries = [];
  let maxNeededStrokes = 1;
  for (const [id, entry] of Object.entries(profile.symbols)) {
    const meta = _SYMBOL_BY_ID.get(id);
    if (!meta || !Array.isArray(entry?.samples) || entry.samples.length === 0) continue;
    if (meta.category === 'math' && !allowMath) continue;
    if (meta.category === 'greek' && !allowGreek) continue;
    if (meta.category === 'number' && !allowNumbers) continue;
    for (let i = 0; i < entry.samples.length; i++) {
      const sc = entry.samples[i].strokeCount;
      if (sc > maxNeededStrokes) maxNeededStrokes = sc;
    }
    entries.push({ id, meta, samples: entry.samples });
  }
  if (entries.length === 0) return null;

  const newBox = _computeBBox(newPts);
  if (!newBox) return null;
  const diagPhys = Math.hypot(newBox.w, newBox.h) * Math.max(0.25, physScale);
  if (diagPhys < 12) return null;

  // Raccoglie fino a 2 candidati precedenti adiacenti in ordine inverso (più recente -> precedente)
  const nearbyIndices = [];
  if (maxNeededStrokes >= 2 && Array.isArray(candidates) && candidates.length > 0) {
    const pad = Math.max(42, Math.max(newBox.w, newBox.h) * 1.4) / Math.max(0.25, physScale);
    const searchStart = Math.max(0, candidates.length - 6);
    for (let i = candidates.length - 1; i >= searchStart && nearbyIndices.length < 2; i--) {
      const cPts = candidates[i]?.points;
      if (!Array.isArray(cPts) || cPts.length < 2) continue;
      const cBox = _computeBBox(cPts);
      if (!cBox) continue;
      const cDiagPhys = Math.hypot(cBox.w, cBox.h) * Math.max(0.25, physScale);
      if (cDiagPhys < 6 || cDiagPhys > diagPhys * 6.5) continue;
      if (_areBBoxesClose(newBox, cBox, pad)) {
        nearbyIndices.push(i);
      }
    }
  }

  // Costruisce probe lazy per 1, 2 e 3 tratti solo quando esiste almeno un campione di quel conteggio.
  const probes = {
    1: _buildNormalizedProbe([newPts]),
    2: nearbyIndices.length >= 1
      ? _buildNormalizedProbe([candidates[nearbyIndices[0]].points, newPts])
      : null,
    3: nearbyIndices.length >= 2
      ? _buildNormalizedProbe([
          candidates[nearbyIndices[1]].points,
          candidates[nearbyIndices[0]].points,
          newPts
        ])
      : null
  };

  let best = null;
  let runnerUp = Infinity;
  let bracketProbe, frame;
  for (let e = 0; e < entries.length; e++) {
    const { id, meta, samples } = entries[e];
    const bracket = bracketPoints && /^(brace|paren|bracket)_/.test(id);
    for (let s = 0; s < samples.length; s++) {
      const sample = samples[s];
      const sc = sample.strokeCount;
      if (requiredStrokeCount && sc !== requiredStrokeCount) continue;
      const probe = sc === 1 && bracket && bracketPoints !== newPts
        ? (bracketProbe ??= _buildNormalizedProbe([bracketPoints]))
        : probes[sc];
      if (!probe) continue;

      // Scarto rapido sulle proporzioni (evita confronti su simboli visibilmente incompatibili).
      let score;
      if (bracket && sc === 1) {
        if (frame === undefined) frame = bracketFrame(probe.flatStrokes[0]);
        if (!frame) continue;
        const example = exampleFrame(sample.strokes[0]);
        if (!example) continue;
        score = _pairStrokeDistance(frame, example);
      } else {
        const ratio = probe.aspectWH / sample.aspectWH;
        if (ratio < 0.42 || ratio > 2.38) continue;
        const d = _compareFlatStrokeSets(probe.flatStrokes, sample.strokes);
        score = d + Math.abs(Math.log(ratio)) * 0.045;
      }
      const threshold = bracket ? 0.095 : sc === 1 ? singleStrokeThreshold : multiStrokeThreshold;
      if (score > threshold) continue;

      if (ambiguityMargin && best && best.id !== id) {
        runnerUp = Math.min(runnerUp, Math.max(best.score, score));
      }
      if (!best || score < best.score) {
        best = {
          id,
          symbol: meta.symbol,
          label: meta.label,
          category: meta.category,
          icon: meta.symbol,
          score,
          strokeCount: sc,
          bbox: probe.box,
          matchedCandidateIndices: sc === 1
            ? []
            : (sc === 2 ? [nearbyIndices[0]] : [nearbyIndices[1], nearbyIndices[0]])
        };
      }
    }
  }

  if (best && ambiguityMargin && runnerUp - best.score < ambiguityMargin) return { ambiguous: true };
  return best;
}

// ------------------------------------------------------------
// Persistenza locale (solo dispositivo corrente, mai cloud/backup)
// ------------------------------------------------------------

export function loadUserSymbolProfile({ requireStorage = false } = {}) {
  try {
    if (typeof localStorage === 'undefined') return createEmptyUserSymbolProfile();
    const raw = localStorage.getItem(profileKey(USER_SYMBOL_PROFILE_STORAGE_KEY));
    if (!raw) return createEmptyUserSymbolProfile();
    return sanitizeUserSymbolProfile(JSON.parse(raw));
  } catch (error) {
    if (requireStorage) throw error;
    return createEmptyUserSymbolProfile();
  }
}

export function saveUserSymbolProfile(profile, { requireStorage = false } = {}) {
  const clean = sanitizeUserSymbolProfile(profile);
  try {
    if (typeof localStorage !== 'undefined') {
      if (countCalibratedSymbols(clean) === 0 && isDefaultSymbolRenderPrefs(clean.renderPrefs)) {
        localStorage.removeItem(profileKey(USER_SYMBOL_PROFILE_STORAGE_KEY));
      } else {
        localStorage.setItem(profileKey(USER_SYMBOL_PROFILE_STORAGE_KEY), JSON.stringify(clean));
      }
    }
  } catch (error) {
    if (requireStorage) throw error;
    // Ignora errori quota/private browsing.
  }
  return clean;
}

export function clearUserSymbolProfile({ preserveRenderPrefs = false, currentProfile = null } = {}) {
  const empty = createEmptyUserSymbolProfile();
  if (preserveRenderPrefs && currentProfile) {
    empty.renderPrefs = getUserSymbolRenderPrefs(currentProfile);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      if (preserveRenderPrefs && !isDefaultSymbolRenderPrefs(empty.renderPrefs)) {
        localStorage.setItem(profileKey(USER_SYMBOL_PROFILE_STORAGE_KEY), JSON.stringify(empty));
      } else {
        localStorage.removeItem(profileKey(USER_SYMBOL_PROFILE_STORAGE_KEY));
      }
    }
  } catch {
    // noop
  }
  return empty;
}
