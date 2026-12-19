// ============================================================
// PREDITTORE KALMAN 2D LEGGERO (Zero-GC, assi X/Y disaccoppiati)
//
// Stima [posizione, velocità, accelerazione smorzata] per ciascun asse
// utilizzando esclusivamente variabili scalari pre-allocate (zero allocazioni
// heap per frame). Progettato per Surface Go 1 (60 Hz, CPU ridotta) e
// iPad Pro (120/240 Hz), ispirato a Google ink-stroke-modeler KalmanPredictor.
// ============================================================

import { fastHypot } from '../../shared/core/helpers.js';

export const KALMAN_TAU_ACC_MS = 40.0;
export const KALMAN_MIN_DT_MS = 2.0;
export const KALMAN_MAX_DT_MS = 56.0;
export const KALMAN_DEFAULT_DT_MS = 16.67;
export const KALMAN_GAP_RESET_MS = 60.0;

const _DEFAULT_SIGMA_MEAS_PX = 1.05;
const _DEFAULT_Q_ACC_PER_MS = 0.000003;
const _MAX_MICRO_DT_R_SCALE = 16.0;
const _MAX_ACC_MAG_FACTOR = 0.25;
const _ACC_PROJ_GAIN = 0.50;

/**
 * Crea uno stato Kalman 1D scalare [p, v, a] con matrice di covarianza 3x3 simmetrica.
 * Zero array interni: 9 scalari float64.
 */
export function createKalmanAxisState() {
  return {
    p: 0,
    v: 0,
    a: 0,
    p00: 0.25,
    p01: 0,
    p02: 0,
    p11: 1.0,
    p12: 0,
    p22: 0.01
  };
}

/**
 * Reinizializza lo stato Kalman 1D sulla posizione iniziale.
 */
export function resetKalmanAxisState(st, pos, invScale = 1.0, sigmaMeasPx = _DEFAULT_SIGMA_MEAS_PX) {
  const s = Number.isFinite(invScale) && invScale > 0 ? invScale : 1.0;
  const invSq = s * s;
  const r0 = sigmaMeasPx * sigmaMeasPx * invSq;
  st.p = pos;
  st.v = 0;
  st.a = 0;
  st.p00 = r0;
  st.p01 = 0;
  st.p02 = 0;
  st.p11 = 1.0 * invSq;
  st.p12 = 0;
  st.p22 = 0.0005 * invSq;
}

/**
 * Esegue un singolo passo Predict + Update del filtro di Kalman 1D.
 * Tutti i calcoli avvengono in-place su `st` senza allocazioni.
 */
export function stepKalmanAxis(
  st,
  meas,
  dtMs,
  invScale = 1.0,
  rMeas = 0.2,
  qAccPerMs = _DEFAULT_Q_ACC_PER_MS,
  tauAccMs = KALMAN_TAU_ACC_MS
) {
  const dt = Math.min(KALMAN_MAX_DT_MS, Math.max(KALMAN_MIN_DT_MS, dtMs));
  const halfDt2 = 0.5 * dt * dt;
  const d = Math.exp(-dt / tauAccMs);

  // Predict stato: x' = F * x
  const pp = st.p + st.v * dt + st.a * halfDt2;
  const pv = st.v + st.a * dt;
  const pa = st.a * d;

  // Rumore di processo scalato con zoom (invScale^2) e intervallo temporale
  const s = Number.isFinite(invScale) && invScale > 0 ? invScale : 1.0;
  const invSq = s * s;
  const q22 = qAccPerMs * dt * invSq;
  const q11 = q22 * dt * dt * 0.25 + 0.0008 * (dt / 16.0) * invSq;
  const q00 = 0.01 * (dt / 16.0) * invSq;

  // Predict covarianza: P' = F * P * F^T + Q (forma simmetrica esplicita)
  const p00 = st.p00;
  const p01 = st.p01;
  const p02 = st.p02;
  const p11 = st.p11;
  const p12 = st.p12;
  const p22 = st.p22;

  const f00 = p00 + dt * p01 + halfDt2 * p02;
  const f01 = p01 + dt * p11 + halfDt2 * p12;
  const f02 = p02 + dt * p12 + halfDt2 * p22;
  const f11 = p11 + dt * p12;
  const f12 = p12 + dt * p22;
  const f22 = d * p22;

  const np00 = f00 + dt * f01 + halfDt2 * f02 + q00;
  const np01 = f01 + dt * f02;
  const np02 = d * f02;
  const np11 = f11 + dt * f12 + q11;
  const np12 = d * f12;
  const np22 = d * f22 + q22;

  // Update misura: H = [1, 0, 0]
  const innov = meas - pp;
  const S = np00 + Math.max(1e-6, rMeas);
  const invS = 1.0 / S;
  const k0 = np00 * invS;
  const k1 = np01 * invS;
  const k2 = np02 * invS;

  st.p = pp + k0 * innov;
  st.v = pv + k1 * innov;
  const maxAcc = _MAX_ACC_MAG_FACTOR * s;
  const nextA = pa + k2 * innov;
  st.a = nextA > maxAcc ? maxAcc : (nextA < -maxAcc ? -maxAcc : nextA);

  const oneMinusK0 = 1.0 - k0;
  st.p00 = Math.max(1e-6, oneMinusK0 * np00);
  st.p01 = oneMinusK0 * np01;
  st.p02 = oneMinusK0 * np02;
  st.p11 = Math.max(1e-6, np11 - k1 * np01);
  st.p12 = np12 - k1 * np02;
  st.p22 = Math.max(1e-6, np22 - k2 * np02);
}

/**
 * Calcola lo spostamento proiettato su `horizonMs` con accelerazione
 * smorzata esponenzialmente (integrale esatto di v0 + a0 * tau * (1 - exp(-t/tau))).
 */
export function projectDampedDisplacement(v, a, horizonMs, tauAccMs = KALMAN_TAU_ACC_MS, accGain = _ACC_PROJ_GAIN) {
  const h = Math.max(0, horizonMs);
  if (h <= 0) return 0;
  const expTerm = Math.exp(-h / tauAccMs);
  const accIntegral = tauAccMs * (h - tauAccMs * (1.0 - expTerm));
  return v * h + a * accGain * accIntegral;
}

// Stati modulo-level riutilizzati ad ogni chiamata (zero allocazioni GC)
const _scratchX = createKalmanAxisState();
const _scratchY = createKalmanAxisState();

/**
 * Esegue il filtro di Kalman 2D leggero (X/Y disaccoppiati) sull'intera finestra
 * causale recente `[0..count-1]`, evitando doppie ingestioni di campioni sovrapposti
 * tra `rawRing` e `bridgePoints` o chiamate consecutive nello stesso frame.
 *
 * Restituisce un oggetto con velocità/accelerazione filtrate e avanzamento proiettato
 * (riutilizzando `out` se fornito per ottenere zero allocazioni).
 */
export function predictKalman2DFromTrail(xs, ys, ts, count, horizonMs, opts = null, out = null) {
  const res = out || {
    valid: false,
    hasTs: false,
    vx: 0,
    vy: 0,
    ax: 0,
    ay: 0,
    speed: 0,
    advX: 0,
    advY: 0
  };
  res.valid = false;
  res.hasTs = false;
  res.vx = 0;
  res.vy = 0;
  res.ax = 0;
  res.ay = 0;
  res.speed = 0;
  res.advX = 0;
  res.advY = 0;

  if (!xs || !ys || count < 2) return res;

  const invScale = Number.isFinite(opts?.invScale) && opts.invScale > 0 ? opts.invScale : 1.0;
  const invSq = invScale * invScale;
  const sigmaMeasPx = Number.isFinite(opts?.sigmaMeasPx) && opts.sigmaMeasPx > 0
    ? opts.sigmaMeasPx
    : _DEFAULT_SIGMA_MEAS_PX;
  const rBase = sigmaMeasPx * sigmaMeasPx * invSq;
  const qAccPerMs = Number.isFinite(opts?.qAccPerMs) && opts.qAccPerMs > 0
    ? opts.qAccPerMs
    : _DEFAULT_Q_ACC_PER_MS;
  const tauAccMs = Number.isFinite(opts?.tauAccMs) && opts.tauAccMs > 0
    ? opts.tauAccMs
    : KALMAN_TAU_ACC_MS;
  const accGain = Number.isFinite(opts?.accGain) ? opts.accGain : _ACC_PROJ_GAIN;
  const defaultDtMs = Number.isFinite(opts?.defaultDtMs) && opts.defaultDtMs >= KALMAN_MIN_DT_MS
    ? Math.min(KALMAN_MAX_DT_MS, opts.defaultDtMs)
    : KALMAN_DEFAULT_DT_MS;
  const maxGapMs = Number.isFinite(opts?.gapResetMs) && opts.gapResetMs > 0
    ? opts.gapResetMs
    : KALMAN_GAP_RESET_MS;

  // Trova l'inizio della sequenza continua più recente (reset dopo gap temporale > 60ms)
  let startIdx = 0;
  if (ts) {
    for (let i = count - 1; i >= 1; i--) {
      const tCurr = ts[i];
      const tPrev = ts[i - 1];
      if (Number.isFinite(tCurr) && Number.isFinite(tPrev) && tCurr > 0 && tPrev > 0) {
        const rawGap = tCurr - tPrev;
        if (rawGap < 0 || rawGap > maxGapMs) {
          startIdx = i;
          break;
        }
      }
    }
  }

  const segCount = count - startIdx;
  if (segCount < 2) return res;

  resetKalmanAxisState(_scratchX, xs[startIdx], invScale, sigmaMeasPx);
  resetKalmanAxisState(_scratchY, ys[startIdx], invScale, sigmaMeasPx);

  let validTsSteps = 0;
  let seededVel = false;

  for (let i = startIdx + 1; i < count; i++) {
    const mx = xs[i];
    const my = ys[i];
    if (!Number.isFinite(mx) || !Number.isFinite(my)) continue;

    const tCurr = ts ? ts[i] : NaN;
    const tPrev = ts ? ts[i - 1] : NaN;
    const hasStepTs = Number.isFinite(tCurr) && Number.isFinite(tPrev) && tCurr > tPrev;
    const rawDt = hasStepTs ? (tCurr - tPrev) : defaultDtMs;
    if (hasStepTs) validTsSteps++;

    // Inflazione quadratica di R per micro-dt (< 4 ms) dovuti a quantizzazione dei timestamp
    let rScale = 1.0;
    if (hasStepTs && rawDt < 4.0) {
      const ratio = 4.0 / Math.max(1.0, rawDt);
      rScale = Math.min(_MAX_MICRO_DT_R_SCALE, ratio * ratio);
    }
    const rMeas = rBase * rScale;

    if (!seededVel) {
      // Seed istantaneo sul primo passo per evitare ritardo di warm-up su tratti brevi (60 Hz)
      const seedDt = hasStepTs
        ? Math.min(KALMAN_MAX_DT_MS, Math.max(4.0, rawDt))
        : defaultDtMs;
      const vx0 = (mx - _scratchX.p) / seedDt;
      const vy0 = (my - _scratchY.p) / seedDt;
      _scratchX.p = mx;
      _scratchX.v = vx0;
      _scratchX.a = 0;
      _scratchX.p00 = rMeas;
      _scratchX.p01 = 0;
      _scratchX.p02 = 0;
      _scratchX.p11 = (hasStepTs && rawDt < 4.0 ? 0.04 : 0.025) * invSq;
      _scratchX.p12 = 0;
      _scratchX.p22 = 0.0004 * invSq;

      _scratchY.p = my;
      _scratchY.v = vy0;
      _scratchY.a = 0;
      _scratchY.p00 = rMeas;
      _scratchY.p01 = 0;
      _scratchY.p02 = 0;
      _scratchY.p11 = (hasStepTs && rawDt < 4.0 ? 0.04 : 0.025) * invSq;
      _scratchY.p12 = 0;
      _scratchY.p22 = 0.0004 * invSq;

      seededVel = true;
      continue;
    }

    const stepDt = Math.min(KALMAN_MAX_DT_MS, Math.max(KALMAN_MIN_DT_MS, rawDt));
    stepKalmanAxis(_scratchX, mx, stepDt, invScale, rMeas, qAccPerMs, tauAccMs);
    stepKalmanAxis(_scratchY, my, stepDt, invScale, rMeas, qAccPerMs, tauAccMs);
  }

  if (!seededVel) return res;

  res.valid = true;
  res.hasTs = validTsSteps > 0;
  res.vx = _scratchX.v;
  res.vy = _scratchY.v;
  res.ax = _scratchX.a;
  res.ay = _scratchY.a;
  res.speed = fastHypot(_scratchX.v, _scratchY.v);

  const effHorizon = Math.max(0, Number.isFinite(horizonMs) ? horizonMs : defaultDtMs);
  res.advX = projectDampedDisplacement(_scratchX.v, _scratchX.a, effHorizon, tauAccMs, accGain);
  res.advY = projectDampedDisplacement(_scratchY.v, _scratchY.a, effHorizon, tauAccMs, accGain);
  return res;
}
