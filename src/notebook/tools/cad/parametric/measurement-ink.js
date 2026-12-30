import { cadInputDelay, recognizeCadWriting } from '../cad-dimensioning.js';
import { recognizeCadNumberInWorker } from '../../shapes/recognition-worker-client.js';
import { extendWriting } from './measurements.js';

// Ink lives only until the user applies or dismisses the proposal. A revision
// invalidates both a pending timeout and a worker reply already in flight.
export function createMeasurementInk({ stage, svgEl, getScene, tap, suggest, hint, profile, physScale }) {
  let job = null, live = null, timer = null, revision = 0, lastRelease = 0;

  function invalidate() {
    clearTimeout(timer);
    revision++;
  }

  function clear() {
    invalidate();
    job = live = null;
  }

  async function read(current, version) {
    const { strokes, angleRad } = current;
    const userProfile = profile?.();
    let result;
    try {
      const task = recognizeCadNumberInWorker({ strokes, angleRad, physScale, preview: true });
      if (task) result = await task;
    } catch { /* Worker non disponibile: usa il riconoscimento geometrico. */ }
    if (revision !== version || job !== current || profile?.() !== userProfile) return;
    if (result === undefined) {
      result = recognizeCadWriting(strokes, angleRad, { userProfile, physScale, preview: true, predictDigit: () => null });
    }
    suggest(current.seg, result);
  }

  function schedule() {
    if (!job) return;
    const delay = cadInputDelay(job.strokes.length, job.last.diag * physScale, job.height);
    timer = setTimeout(read, delay, job, revision);
  }

  function drawStroke(points) {
    return svgEl('polyline', {
      points: points.map(p => p.x + ',' + p.y).join(' '), stroke: '#7c3aed',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': 2.4,
      fill: 'none', 'pointer-events': 'none'
    }, stage);
  }

  return {
    clear,
    get active() { return !!job; },
    get segment() { return job?.seg; },
    begin(pt, label, scene = null) {
      invalidate();
      if (performance.now() - lastRelease > 3500) job = null;
      live = { points: [pt], label, moved: false, scene };
    },
    move(pt) {
      if (!live) return;
      const prev = live.points.at(-1), start = live.points[0];
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.5) return;
      live.points.push(pt);
      if (Math.hypot(pt.x - start.x, pt.y - start.y) >= 4) live.moved = true;
      if (!live.element?.isConnected) live.element = drawStroke(live.points);
      else {
        const sample = stage.createSVGPoint();
        sample.x = pt.x;
        sample.y = pt.y;
        live.element.points.appendItem(sample);
      }
    },
    finish(cancel) {
      if (!live) return;
      const { points, moved, label, scene } = live;
      live = null;
      if (cancel) { schedule(); return; }
      const next = (moved || job) && extendWriting(scene || getScene(), job, { points }, physScale);
      if (next) {
        job = next;
        lastRelease = performance.now();
        hint('Completa la misura · Attendi la lettura per confermare');
        schedule();
      } else {
        clear();
        if (!moved) tap(points[0], label);
        else if (scene?.lines[0]?.seg.diagonal) hint('Scrivi vicino al centro della diagonale o usa il tastierino');
        else if (scene) hint('Scrivi vicino a C oppure tocca di nuovo l’arco');
        else hint('Segmento non individuato · Scrivi vicino al centro o tocca il lato');
      }
    },
    draw() {
      for (const stroke of job?.strokes || []) drawStroke(stroke.points);
      if (live) live.element = drawStroke(live.points);
    }
  };
}
