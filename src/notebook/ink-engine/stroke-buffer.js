/**
 * @module notebook/ink-engine/stroke-buffer
 *
 * Buffer compatto Structure-of-Arrays (SoA) basato su TypedArray per i punti
 * consolidati dello stroke attivo:
 *   - zero allocazioni nel percorso caldo (`push` con raddoppio ammortizzato)
 *   - aggiornamento O(1) in-place per correzioni testa/coda o pressione iniziale
 *   - export diretto di array tipizzati compatti pronti per trasferimento zero-copy
 *     verso Worker (`OffscreenCanvas` / Tile Cache nello Step 2).
 */

export const SOA_FLAG_PRESSURE_FALLBACK = 1;
export const SOA_FLAG_MICRO_SMOOTHED = 2;

export function createStrokeSoABuffer(initialCapacity = 128) {
  let cap = Math.max(16, initialCapacity | 0);
  let count = 0;

  let xs = new Float32Array(cap);
  let ys = new Float32Array(cap);
  let pressures = new Float32Array(cap);
  let tiltXs = new Float32Array(cap);
  let tiltYs = new Float32Array(cap);
  let speeds = new Float32Array(cap);
  let timeStamps = new Float64Array(cap);
  let flags = new Uint8Array(cap);

  function _grow() {
    const nextCap = cap * 2;
    const nextXs = new Float32Array(nextCap);
    const nextYs = new Float32Array(nextCap);
    const nextPressures = new Float32Array(nextCap);
    const nextTiltXs = new Float32Array(nextCap);
    const nextTiltYs = new Float32Array(nextCap);
    const nextSpeeds = new Float32Array(nextCap);
    const nextTimeStamps = new Float64Array(nextCap);
    const nextFlags = new Uint8Array(nextCap);

    nextXs.set(xs);
    nextYs.set(ys);
    nextPressures.set(pressures);
    nextTiltXs.set(tiltXs);
    nextTiltYs.set(tiltYs);
    nextSpeeds.set(speeds);
    nextTimeStamps.set(timeStamps);
    nextFlags.set(flags);

    xs = nextXs;
    ys = nextYs;
    pressures = nextPressures;
    tiltXs = nextTiltXs;
    tiltYs = nextTiltYs;
    speeds = nextSpeeds;
    timeStamps = nextTimeStamps;
    flags = nextFlags;
    cap = nextCap;
  }

  return {
    push(x, y, pressure, tiltX = 0, tiltY = 0, speed = 0, timeStamp = 0, ptFlags = 0) {
      if (count >= cap) _grow();
      const idx = count++;
      xs[idx] = x;
      ys[idx] = y;
      pressures[idx] = pressure;
      tiltXs[idx] = tiltX;
      tiltYs[idx] = tiltY;
      speeds[idx] = speed;
      timeStamps[idx] = timeStamp;
      flags[idx] = ptFlags;
      return idx;
    },

    updateAt(idx, x, y, pressure, tiltX = 0, tiltY = 0, speed = 0, timeStamp = 0, ptFlags = null) {
      if (idx < 0 || idx >= count) return false;
      xs[idx] = x;
      ys[idx] = y;
      pressures[idx] = pressure;
      tiltXs[idx] = tiltX;
      tiltYs[idx] = tiltY;
      speeds[idx] = speed;
      timeStamps[idx] = timeStamp;
      if (ptFlags !== null) flags[idx] = ptFlags;
      return true;
    },

    setPressureAt(idx, pressure, clearFallback = true) {
      if (idx < 0 || idx >= count) return false;
      pressures[idx] = pressure;
      if (clearFallback) flags[idx] &= ~SOA_FLAG_PRESSURE_FALLBACK;
      return true;
    },

    getLength() {
      return count;
    },

    getCapacity() {
      return cap;
    },

    readInto(idx, out) {
      if (!out || idx < 0 || idx >= count) return null;
      out.x = xs[idx];
      out.y = ys[idx];
      out.pressure = pressures[idx];
      out.tiltX = tiltXs[idx];
      out.tiltY = tiltYs[idx];
      out.speed = speeds[idx];
      out.timeStamp = timeStamps[idx];
      return out;
    },

    toPointObject(idx, pointerType = 'pen') {
      if (idx < 0 || idx >= count) return null;
      return {
        x: xs[idx],
        y: ys[idx],
        pressure: pressures[idx],
        tiltX: tiltXs[idx],
        tiltY: tiltYs[idx],
        speed: speeds[idx],
        pointerType,
        timeStamp: timeStamps[idx]
      };
    },

    exportPackedData() {
      return {
        count,
        x: xs.slice(0, count),
        y: ys.slice(0, count),
        pressure: pressures.slice(0, count),
        tiltX: tiltXs.slice(0, count),
        tiltY: tiltYs.slice(0, count),
        speed: speeds.slice(0, count),
        timeStamp: timeStamps.slice(0, count),
        flags: flags.slice(0, count)
      };
    }
  };
}
