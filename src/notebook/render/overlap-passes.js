/**
 * @module notebook/render/overlap-passes
 *
 * Suddivide una sequenza continua di punti (`spine`) in passate prive di
 * auto-sovrapposizioni interne (inversioni di direzione o incroci/ripassi)
 * in modo deterministico tra anteprima live, render definitivo, tile cache ed
 * export vettoriale.
 *
 * Un tratto lineare o curvo senza ripassi su se stesso resta un'unica passata
 * `[0 .. count-1]` senza alcuna giunzione interna.
 */

const MIN_REVERSAL_DOT = -0.15; // > ~98.6 deg

/**
 * Restituisce un array di intervalli `{ start, end, roundStart, roundEnd }`
 * che partizionano `[0 .. count - 1]`.
 *
 * @param {number} count
 * @param {(idx: number) => number} getX
 * @param {(idx: number) => number} getY
 * @param {(idx: number) => number} getHalfWidth
 * @returns {Array<{ start: number, end: number, roundStart: boolean, roundEnd: boolean }>}
 */
export function computeCumulativeOverlapPasses(count, getX, getY, getHalfWidth) {
  if (!(count >= 2)) {
    return count === 1
      ? [{ start: 0, end: 0, roundStart: true, roundEnd: true }]
      : [];
  }
  if (count === 2) {
    return [{ start: 0, end: 1, roundStart: true, roundEnd: true }];
  }

  const cumArc = new Float64Array(count);
  for (let i = 1; i < count; i++) {
    const dx = getX(i) - getX(i - 1);
    const dy = getY(i) - getY(i - 1);
    cumArc[i] = cumArc[i - 1] + Math.hypot(dx, dy);
  }

  const passes = [];
  let passStart = 0;
  let passRoundStart = true;

  let dirAnchorIdx = 0;
  let dirAnchorX = getX(0);
  let dirAnchorY = getY(0);
  let hasDir = false;
  let prevUx = 0;
  let prevUy = 0;

  // Ancore campionate della passata corrente per rilevare auto-incroci in O(K)
  const anchors = [0];
  let lastAnchorArc = 0;

  const resetPassTracking = (startIdx, nextRoundStart) => {
    passStart = startIdx;
    passRoundStart = nextRoundStart;
    dirAnchorIdx = startIdx;
    dirAnchorX = getX(startIdx);
    dirAnchorY = getY(startIdx);
    hasDir = false;
    prevUx = 0;
    prevUy = 0;
    anchors.length = 0;
    anchors.push(startIdx);
    lastAnchorArc = cumArc[startIdx];
  };

  for (let i = 1; i < count; i++) {
    const xi = getX(i);
    const yi = getY(i);
    const hw = Math.max(0.5, getHalfWidth(i));
    const arcInPass = cumArc[i] - cumArc[passStart];

    // 1) Controllo inversione di direzione (tratteggio avanti/indietro)
    const ddx = xi - dirAnchorX;
    const ddy = yi - dirAnchorY;
    const dLen = Math.hypot(ddx, ddy);
    const dirStepMin = Math.max(1.8, hw * 0.65);

    if (dLen >= dirStepMin) {
      const ux = ddx / dLen;
      const uy = ddy / dLen;
      if (hasDir && arcInPass >= Math.max(3.0, hw * 0.85)) {
        const dot = prevUx * ux + prevUy * uy;
        if (dot < MIN_REVERSAL_DOT && dirAnchorIdx > passStart) {
          passes.push({
            start: passStart,
            end: dirAnchorIdx,
            roundStart: passRoundStart,
            roundEnd: true
          });
          resetPassTracking(dirAnchorIdx, true);
          // Rivaluta il passo [dirAnchorIdx -> i] come avvio della nuova passata
          const ndx = xi - dirAnchorX;
          const ndy = yi - dirAnchorY;
          const ndLen = Math.hypot(ndx, ndy);
          if (ndLen >= 0.5) {
            prevUx = ndx / ndLen;
            prevUy = ndy / ndLen;
            hasDir = true;
            dirAnchorIdx = i;
            dirAnchorX = xi;
            dirAnchorY = yi;
          }
          continue;
        }
      }
      prevUx = ux;
      prevUy = uy;
      hasDir = true;
      dirAnchorIdx = i;
      dirAnchorX = xi;
      dirAnchorY = yi;
    }

    // 2) Controllo incrocio/rientro su un segmento precedente della passata corrente
    if (arcInPass >= Math.max(10, hw * 4.5)) {
      const minSepArc = Math.max(10, hw * 4.2);
      const startScan = anchors.length > 260 ? anchors.length - 260 : 0;
      let crossed = false;
      for (let a = startScan; a < anchors.length; a++) {
        const j = anchors[a];
        if (cumArc[i] - cumArc[j] < minSepArc) break;
        const hwJ = Math.max(0.5, getHalfWidth(j));
        const reach = (hw + hwJ) * 0.92;
        const rx = xi - getX(j);
        const ry = yi - getY(j);
        if (rx * rx + ry * ry < reach * reach && i - 1 > passStart) {
          passes.push({
            start: passStart,
            end: i - 1,
            roundStart: passRoundStart,
            roundEnd: false
          });
          resetPassTracking(i - 1, false);
          crossed = true;
          break;
        }
      }
      if (crossed) {
        const ndx = xi - dirAnchorX;
        const ndy = yi - dirAnchorY;
        const ndLen = Math.hypot(ndx, ndy);
        if (ndLen >= 0.5) {
          prevUx = ndx / ndLen;
          prevUy = ndy / ndLen;
          hasDir = true;
          dirAnchorIdx = i;
          dirAnchorX = xi;
          dirAnchorY = yi;
        }
        continue;
      }
    }

    const anchorStep = Math.max(2.0, hw * 0.6);
    if (cumArc[i] - lastAnchorArc >= anchorStep) {
      anchors.push(i);
      lastAnchorArc = cumArc[i];
    }
  }

  if (passStart < count - 1) {
    passes.push({
      start: passStart,
      end: count - 1,
      roundStart: passRoundStart,
      roundEnd: true
    });
  } else if (passes.length === 0) {
    passes.push({
      start: 0,
      end: count - 1,
      roundStart: true,
      roundEnd: true
    });
  } else {
    passes[passes.length - 1].roundEnd = true;
  }

  return passes;
}
