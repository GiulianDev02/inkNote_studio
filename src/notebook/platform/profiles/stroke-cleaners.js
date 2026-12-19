/**
 * @module notebook/platform/profiles/stroke-cleaners
 *
 * Funzioni pure e non distruttive di pulizia delle estremità di un tratto
 * (atterraggio iniziale e sollevamento finale stilo) condivise tra iOS e Android.
 */

import {
  resolveRecognitionPhysScale,
  scalePointsToRecognitionSpace,
  unscalePointsFromRecognitionSpace
} from '../../tools/shapes/recognition-scale.js';

function _pathLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

export function trimClusterHead(points, maxClusterRadius = 5.0, { preserveCorners = false } = {}) {
  if (!Array.isArray(points) || points.length < 6) return points;
  const head = points[0];
  let headCut = 0;
  let arcLen = 0;
  const maxCut = points.length - 4;
  while (headCut < maxCut) {
    const cur = points[headCut];
    const next = points[headCut + 1];
    const seg = Math.hypot(next.x - cur.x, next.y - cur.y);
    if (Math.hypot(next.x - head.x, next.y - head.y) > maxClusterRadius) break;
    arcLen += seg;
    headCut++;
  }
  if (headCut <= 0) return points;
  if (preserveCorners) {
    const cutPt = points[headCut];
    const chord = Math.hypot(cutPt.x - head.x, cutPt.y - head.y);
    const hasLowPressure = head.pressure != null && head.pressure <= 0.12;
    if (!hasLowPressure && chord >= 1.5 && arcLen <= chord * 1.25) {
      return points;
    }
  }
  return points.slice(headCut);
}

export function trimClusterTail(points, maxClusterRadius = 6.5, { preserveCorners = false } = {}) {
  if (!Array.isArray(points) || points.length < 6) return points;
  const n = points.length;
  const tip = points[n - 1];
  const minKeep = 4;

  let cutIdx = n - 1;
  let arcLen = 0;
  while (cutIdx > minKeep) {
    const cur = points[cutIdx];
    const p = points[cutIdx - 1];
    if (Math.hypot(tip.x - p.x, tip.y - p.y) > maxClusterRadius) break;
    arcLen += Math.hypot(cur.x - p.x, cur.y - p.y);
    cutIdx--;
  }
  if (cutIdx >= n - 1) return points;
  if (preserveCorners) {
    const cutPt = points[cutIdx];
    const chord = Math.hypot(tip.x - cutPt.x, tip.y - cutPt.y);
    const hasLowPressure = tip.pressure != null && tip.pressure <= 0.12;
    if (!hasLowPressure && chord >= 1.5 && arcLen <= chord * 1.25) {
      return points;
    }
  }
  return points.slice(0, cutIdx + 1);
}

/**
 * Rimuove da 1 a 3 micro-punti di scatto da sollevamento (<= maxHookPx totali)
 * quando deviano bruscamente dalla tangente di uscita del tratto.
 */
export function trimLiftOffHook(points, maxHookPx = 15, minDot = 0.58, { preserveCorners = false } = {}) {
  if (!Array.isArray(points) || points.length < 6) return points;
  let pts = points;
  for (let iter = 0; iter < 3 && pts.length >= 6; iter++) {
    const n = pts.length;
    const last = pts[n - 1];
    const prev = pts[n - 2];
    const slipLen = Math.hypot(last.x - prev.x, last.y - prev.y);
    if (slipLen <= 0.3 || slipLen > maxHookPx) break;

    if (preserveCorners) {
      const prev2 = pts[n - 3];
      const ldx = prev.x - prev2.x;
      const ldy = prev.y - prev2.y;
      const lLen = Math.hypot(ldx, ldy);
      const hasLowPressure = last.pressure != null && last.pressure <= 0.12;
      if (!hasLowPressure && lLen >= 1.5) {
        const localDot = ((last.x - prev.x) * ldx + (last.y - prev.y) * ldy) / (slipLen * lLen);
        if (localDot >= 0.65 && (slipLen + lLen) >= 5.0) break;
      }
    }

    let anchorIdx = n - 2;
    while (anchorIdx > 0 && Math.hypot(prev.x - pts[anchorIdx].x, prev.y - pts[anchorIdx].y) < 16) {
      anchorIdx--;
    }
    const bdx = prev.x - pts[anchorIdx].x;
    const bdy = prev.y - pts[anchorIdx].y;
    const bLen = Math.hypot(bdx, bdy);
    if (bLen < 8) break;
    const dot = ((last.x - prev.x) * bdx + (last.y - prev.y) * bdy) / (slipLen * bLen);
    if (dot >= minDot) break;

    if (preserveCorners) {
      const hasLowPressure = last.pressure != null && last.pressure <= 0.12;
      const isTinyMicroSpur = slipLen <= 3.6 && dot < 0.25;
      const isSharpReversal = dot < -0.15;
      if (!hasLowPressure && !isTinyMicroSpur && !isSharpReversal) break;
    }

    pts = pts.slice(0, n - 1);
  }
  return pts;
}

/**
 * Rimuove da 1 a 3 micro-punti di atterraggio iniziale (<= maxHookPx totali)
 * quando deviano bruscamente dalla direzione d'ingresso del tratto.
 */
export function trimLandingHook(points, maxHookPx = 14, minDot = 0.55, { preserveCorners = false } = {}) {
  if (!Array.isArray(points) || points.length < 6) return points;
  let pts = points;
  for (let iter = 0; iter < 3 && pts.length >= 6; iter++) {
    const first = pts[0];
    const next = pts[1];
    const slipLen = Math.hypot(next.x - first.x, next.y - first.y);
    if (slipLen <= 0.3 || slipLen > maxHookPx) break;

    if (preserveCorners) {
      const next2 = pts[2];
      const ldx = next2.x - next.x;
      const ldy = next2.y - next.y;
      const lLen = Math.hypot(ldx, ldy);
      const hasLowPressure = first.pressure != null && first.pressure <= 0.12;
      if (!hasLowPressure && lLen >= 1.5) {
        const localDot = ((next.x - first.x) * ldx + (next.y - first.y) * ldy) / (slipLen * lLen);
        if (localDot >= 0.65 && (slipLen + lLen) >= 5.0) break;
      }
    }

    let anchorIdx = 1;
    while (anchorIdx < pts.length - 1 && Math.hypot(pts[anchorIdx].x - next.x, pts[anchorIdx].y - next.y) < 16) {
      anchorIdx++;
    }
    const fdx = pts[anchorIdx].x - next.x;
    const fdy = pts[anchorIdx].y - next.y;
    const fLen = Math.hypot(fdx, fdy);
    if (fLen < 8) break;
    const dot = ((next.x - first.x) * fdx + (next.y - first.y) * fdy) / (slipLen * fLen);
    if (dot >= minDot) break;

    if (preserveCorners) {
      const hasLowPressure = first.pressure != null && first.pressure <= 0.12;
      const isTinyMicroSpur = slipLen <= 3.6 && dot < 0.25;
      const isSharpReversal = dot < -0.15;
      if (!hasLowPressure && !isTinyMicroSpur && !isSharpReversal) break;
    }

    pts = pts.slice(1);
  }
  return pts;
}

/**
 * Pulizia conservativa per tratti al rilascio (frecce, simboli matematici, lettere greche):
 * elimina solo il cluster stazionario finale e micro-uncini <= 8.2px dovuti al sollevamento
 * dello stilo, proteggendo grazie/serife di parentesi `[ ]`, `{ }`, `∑` e `∫`.
 */
export function cleanStylusReleasePoints(rawPoints, tailTrimRadius = 6.5, opts = null) {
  if (!Array.isArray(rawPoints) || rawPoints.length < 5) return rawPoints;
  const physScale = opts ? resolveRecognitionPhysScale(opts) : 1.0;
  const srcPts = scalePointsToRecognitionSpace(rawPoints, physScale);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < srcPts.length; i++) {
    const p = srcPts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - srcPts[i - 1].x, p.y - srcPts[i - 1].y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);

  const isCompactCurved = diag < 58 && pathLen > diag * 1.75;
  const scale = diag >= 58
    ? 1
    : Math.max(0.20, (diag - 10) / 48) * (isCompactCurved ? 0.45 : 1);

  const hookMax = Math.min(8.2, Math.max(1.5, 8.2 * scale));
  const tailRadius = Math.min(3.2, Math.max(1.1, tailTrimRadius * scale * 0.50));
  const headRadius = Math.min(2.6, Math.max(1.0, 4.5 * scale * 0.55));

  let pts = trimLiftOffHook(srcPts, hookMax, 0.58, { preserveCorners: true });
  pts = trimClusterTail(pts, tailRadius, { preserveCorners: true });
  pts = trimLandingHook(pts, hookMax, 0.50, { preserveCorners: true });
  pts = trimClusterHead(pts, headRadius, { preserveCorners: true });
  return unscalePointsFromRecognitionSpace(pts, physScale);
}

/**
 * Pulizia non distruttiva delle estremità per forme chiuse (cerchi, ellissi,
 * rettangoli, triangoli): rimuove sbavature di appoggio/stacco prima della chiusura
 * mantenendo intatti lati, archi e vertici.
 */
export function cleanStylusShapePoints(rawPoints, tailTrimRadius = 10.5, opts = null) {
  if (!Array.isArray(rawPoints) || rawPoints.length < 8) return rawPoints;
  const physScale = opts ? resolveRecognitionPhysScale(opts) : 1.0;
  const srcPts = scalePointsToRecognitionSpace(rawPoints, physScale);
  let pts = trimLiftOffHook(srcPts, 16, 0.58);
  pts = trimClusterTail(pts, tailTrimRadius);
  pts = trimLandingHook(pts, 15, 0.52);
  pts = trimClusterHead(pts, 5.5);

  if (pts.length >= 10 && _pathLength(pts) > 55) {
    const out = new Array(pts.length);
    out[0] = pts[0];
    out[pts.length - 1] = pts[pts.length - 1];
    for (let i = 1; i < pts.length - 1; i++) {
      out[i] = {
        ...pts[i],
        x: 0.22 * pts[i - 1].x + 0.56 * pts[i].x + 0.22 * pts[i + 1].x,
        y: 0.22 * pts[i - 1].y + 0.56 * pts[i].y + 0.22 * pts[i + 1].y
      };
    }
    return unscalePointsFromRecognitionSpace(out, physScale);
  }
  return unscalePointsFromRecognitionSpace(pts, physScale);
}

/**
 * Rimuove micro-ganci di atterraggio/sollevamento ai soli estremi e cluster stazionari
 * su copie temporanee usate SOLO per il riconoscimento linee.
 */
export function cleanStylusLinePoints(rawPoints, tailTrimRadius = 7.5, opts = null) {
  if (!Array.isArray(rawPoints) || rawPoints.length < 4) return rawPoints;
  const physScale = opts ? resolveRecognitionPhysScale(opts) : 1.0;
  const srcPts = scalePointsToRecognitionSpace(rawPoints, physScale);

  let pts = trimLiftOffHook(srcPts, 15, 0.62);
  pts = trimClusterTail(pts, tailTrimRadius);
  if (pts.length < 5) return unscalePointsFromRecognitionSpace(pts, physScale);

  pts = trimLandingHook(pts, 14, 0.58);
  pts = trimClusterHead(pts, 5.5);

  if (pts.length < 8) return unscalePointsFromRecognitionSpace(pts, physScale);

  const totalChord = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
  if (totalChord < 50) return unscalePointsFromRecognitionSpace(pts, physScale);

  const n = pts.length;
  const maxHeadTrimDist = Math.min(18, totalChord * 0.15);
  const maxTailTrimDist = Math.min(20, totalChord * 0.16);
  const maxIdxLimit = Math.max(1, Math.floor(n * 0.20));

  let coreStart = 0;
  let acc = 0;
  while (coreStart < maxIdxLimit && coreStart < n - 5) {
    const seg = Math.hypot(pts[coreStart + 1].x - pts[coreStart].x, pts[coreStart + 1].y - pts[coreStart].y);
    if (acc + seg > maxHeadTrimDist) break;
    acc += seg;
    coreStart++;
  }

  let coreEnd = n - 1;
  acc = 0;
  while (coreEnd > n - 1 - maxIdxLimit && coreEnd > coreStart + 4) {
    const seg = Math.hypot(pts[coreEnd].x - pts[coreEnd - 1].x, pts[coreEnd].y - pts[coreEnd - 1].y);
    if (acc + seg > maxTailTrimDist) break;
    acc += seg;
    coreEnd--;
  }

  const cdx = pts[coreEnd].x - pts[coreStart].x;
  const cdy = pts[coreEnd].y - pts[coreStart].y;
  const coreLen = Math.hypot(cdx, cdy);
  if (coreLen >= 40) {
    const ux = cdx / coreLen;
    const uy = cdy / coreLen;
    const nx = -uy;
    const ny = ux;

    let trimStart = 0;
    for (let i = 0; i < coreStart; i++) {
      const segDx = pts[i + 1].x - pts[i].x;
      const segDy = pts[i + 1].y - pts[i].y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen < 0.25) {
        trimStart = i + 1;
        continue;
      }
      const dot = (segDx * ux + segDy * uy) / segLen;
      const perpOff = Math.abs((pts[i].x - pts[coreStart].x) * nx + (pts[i].y - pts[coreStart].y) * ny);
      if (dot < 0.72 || perpOff > 2.2) {
        trimStart = i + 1;
      }
    }

    let trimEnd = n - 1;
    for (let i = n - 1; i > coreEnd; i--) {
      const segDx = pts[i].x - pts[i - 1].x;
      const segDy = pts[i].y - pts[i - 1].y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen < 0.25) {
        trimEnd = i - 1;
        continue;
      }
      const dot = (segDx * ux + segDy * uy) / segLen;
      const perpOff = Math.abs((pts[i].x - pts[coreEnd].x) * nx + (pts[i].y - pts[coreEnd].y) * ny);
      if (dot < 0.72 || perpOff > 2.2) {
        trimEnd = i - 1;
      }
    }

    if (trimEnd - trimStart + 1 >= 6 && (trimStart > 0 || trimEnd < n - 1)) {
      const sliced = pts.slice(trimStart, trimEnd + 1);
      const slicedChord = Math.hypot(sliced[sliced.length - 1].x - sliced[0].x, sliced[sliced.length - 1].y - sliced[0].y);
      if (slicedChord >= 40) {
        pts = sliced;
      }
    }
  }

  if (pts.length >= 6 && _pathLength(pts) > 35) {
    let cur = pts;
    for (let pass = 0; pass < 3; pass++) {
      const next = new Array(cur.length);
      next[0] = cur[0];
      next[cur.length - 1] = cur[cur.length - 1];
      for (let i = 1; i < cur.length - 1; i++) {
        next[i] = {
          ...cur[i],
          x: 0.25 * cur[i - 1].x + 0.5 * cur[i].x + 0.25 * cur[i + 1].x,
          y: 0.25 * cur[i - 1].y + 0.5 * cur[i].y + 0.25 * cur[i + 1].y
        };
      }
      cur = next;
    }
    return unscalePointsFromRecognitionSpace(cur, physScale);
  }

  return unscalePointsFromRecognitionSpace(pts, physScale);
}

/**
 * Filtro condiviso su `pointerup` per evitare l'aggiunta di code spuria da hover
 * o salti/inversioni improvvise durante il sollevamento dello stilo.
 */
export function shouldCaptureStylusPointerUpEndpoint(e, prevPt, lastPt, upPt, opts = null) {
  if (!e || !upPt) return false;
  if (e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0)) {
    return false;
  }
  if (!lastPt) return true;
  const physScale = opts ? resolveRecognitionPhysScale(opts) : 1.0;
  const dx = upPt.x - lastPt.x;
  const dy = upPt.y - lastPt.y;
  const dist = Math.hypot(dx, dy);
  const distPhys = dist * physScale;
  if (distPhys <= 0.5 || distPhys > 4.0) return false;
  let anchorPt = prevPt;
  const pts = opts && Array.isArray(opts.points) ? opts.points : null;
  if (pts && pts.length >= 2) {
    const startScan = pts.length - 2;
    const minScan = Math.max(0, pts.length - 14);
    for (let i = startScan; i >= minScan; i--) {
      const cand = pts[i];
      if (!cand) continue;
      if (Math.hypot(lastPt.x - cand.x, lastPt.y - cand.y) * physScale >= 2.0) {
        anchorPt = cand;
        break;
      }
    }
  }
  if (anchorPt) {
    const pdx = lastPt.x - anchorPt.x;
    const pdy = lastPt.y - anchorPt.y;
    const pLen = Math.hypot(pdx, pdy);
    const pLenPhys = pLen * physScale;
    if (pLenPhys >= 2.0 && dist > 1e-6 && pLen > 1e-6) {
      const dot = (dx * pdx + dy * pdy) / (dist * pLen);
      if (dot < 0.45) return false;
    }
  }
  return true;
}

/**
 * Variante Desktop/Surface per `pointerup`: Windows Chromium emette tipicamente
 * `buttons === 0` e `pressure === 0` sul sollevamento finale dello stilo.
 * Accetta la chiusura del tratto solo se il tratto ha già visto contatto reale
 * (o >= 2 punti già catturati), estende la soglia ai movimenti rapidi a 60Hz
 * proporzionata all'ultimo passo (`10..20 px`) e blocca comunque ganci all'indietro.
 */
export function shouldCaptureDesktopPointerUpEndpoint(e, prevPt, lastPt, upPt, opts = null) {
  if (!e || !upPt) return false;
  if (e.pointerType === 'pen' && e.buttons === 0 && !(e.pressure > 0)) {
    const hasRealContact = Boolean(
      opts?.hasSeenRealPressure ||
      (Array.isArray(opts?.points) && opts.points.length >= 2)
    );
    if (!hasRealContact) return false;
  }
  if (!lastPt) return true;

  const physScale = opts ? resolveRecognitionPhysScale(opts) : 1.0;
  const dx = upPt.x - lastPt.x;
  const dy = upPt.y - lastPt.y;
  const dist = Math.hypot(dx, dy);
  const distPhys = dist * physScale;
  const recentStepPhys = prevPt
    ? Math.hypot(lastPt.x - prevPt.x, lastPt.y - prevPt.y) * physScale
    : 0;
  const maxDistPhys = prevPt
    ? Math.max(24.0, Math.min(110.0, recentStepPhys * 2.6 + 12.0))
    : 48.0;
  if (distPhys <= 0.5 || distPhys > maxDistPhys) return false;

  let anchorPt = prevPt;
  const pts = opts && Array.isArray(opts.points) ? opts.points : null;
  if (pts && pts.length >= 2) {
    const startScan = pts.length - 2;
    const minScan = Math.max(0, pts.length - 14);
    for (let i = startScan; i >= minScan; i--) {
      const cand = pts[i];
      if (!cand) continue;
      if (Math.hypot(lastPt.x - cand.x, lastPt.y - cand.y) * physScale >= 2.0) {
        anchorPt = cand;
        break;
      }
    }
  }
  if (anchorPt) {
    const pdx = lastPt.x - anchorPt.x;
    const pdy = lastPt.y - anchorPt.y;
    const pLen = Math.hypot(pdx, pdy);
    const pLenPhys = pLen * physScale;
    if (pLenPhys >= 2.0 && dist > 1e-6 && pLen > 1e-6) {
      const dot = (dx * pdx + dy * pdy) / (dist * pLen);
      const minDot = distPhys <= 6.0 ? -0.15 : -0.25;
      if (dot < minDot) return false;
    }
  }
  return true;
}

