#!/usr/bin/env node
/**
 * Reference-trace benchmark for InkNote Studio's writing pipeline.
 * Runs the real Stage 2 -> Stage 2.5/3 (live) -> Stage 4 (post-smooth) ->
 * post-compaction -> ink-ribbon geometry & taper pipeline on deterministic
 * synthetic traces so changes can be compared objectively before/after.
 *
 * Usage:
 *   node scripts/bench-ink.mjs
 *   node scripts/bench-ink.mjs --json
 */

import { getDeviceProfile } from '../src/notebook/platform/profiles/index.js';
import {
  resolvePreprocessDedupThreshold,
  resolvePreprocessReboundThreshold,
  preprocessInputBatch,
  copyRawAnchorPoint
} from '../src/notebook/tools/filters/preprocess.js';
import { createLiveFilter } from '../src/notebook/tools/filters/live-filter.js';
import { computePostSmoothedPoints } from '../src/notebook/tools/filters/post-smoothing.js';
import { compactStrokePointsPostWrite } from '../src/notebook/tools/filters/post-compaction.js';
import { getInkPipelineConfig } from '../src/notebook/tools/filters/pipeline-config.js';
import { buildContinuousInkRibbonGeometry } from '../src/notebook/render/ink-ribbon.js';
import { computeDynamicExitTaper } from '../src/notebook/render/stroke-renderer.js';

const DEFAULT_PARAMS = Object.freeze({
  stabilization: 0.30,
  smoothing: 0.35,
  baseJitterStrength: 50,
  diagonalWobbleStrength: 65,
  stabilizerAlgorithm: 'one-euro',
  smoothingAlgorithm: 'auto',
  pressureSmoothing: 0,
  scale: 1.0,
  dynamicEntryTaper: false
});

function dist(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function distToPolyline(px, py, poly) {
  if (!poly || poly.length === 0) return 0;
  if (poly.length === 1) return dist(px, py, poly[0].x, poly[0].y);
  let best = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const d = distToSegment(px, py, poly[i].x, poly[i].y, poly[i + 1].x, poly[i + 1].y);
    if (d < best) best = d;
  }
  return best;
}

function segmentsIntersect(a, b, c, d) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const cdx = d.x - c.x;
  const cdy = d.y - c.y;
  const denom = abx * cdy - aby * cdx;
  if (Math.abs(denom) <= 1e-9) return false;
  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const t = (acx * cdy - acy * cdx) / denom;
  const u = (acx * aby - acy * abx) / denom;
  return t > 0.001 && t < 0.999 && u > 0.001 && u < 0.999;
}

function countOutlineKnots(outline) {
  if (!Array.isArray(outline) || outline.length < 4) return 0;
  const n = outline.length;
  let knots = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    // Skip edges too close along the perimeter to ignore touching corners/caps
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (j - i <= 2 || (n - (j - i)) <= 2) continue;
      const c = outline[j];
      const d = outline[(j + 1) % n];
      if (segmentsIntersect(a, b, c, d)) {
        knots++;
      }
    }
  }
  return knots;
}

function detNoise(seed, i) {
  return Math.sin(i * 1.73 + seed * 12.9898) * 0.55 +
    Math.sin(i * 4.19 + seed * 4.1414) * 0.30 +
    Math.cos(i * 7.07 + seed * 2.7183) * 0.15;
}

function buildReferenceTraces() {
  const traces = [];

  // 1. Surface Go 60 Hz fast horizontal line
  {
    const dt = 1000 / 60;
    const steps = 28;
    const ideal = [];
    const raw = [];
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const x = 60 + 360 * t;
      const y = 120 + Math.sin(t * Math.PI) * 1.5;
      ideal.push({ x, y });
      const jitterY = (i === 0 || i === steps - 1) ? 0 : detNoise(1, i) * 0.45;
      raw.push({
        x,
        y: y + jitterY,
        pressure: Math.max(0.15, Math.min(0.85, 0.55 + Math.sin(t * Math.PI) * 0.18)),
        tiltX: 12,
        tiltY: -6,
        pointerType: 'pen',
        timeStamp: 1000 + i * dt
      });
    }
    traces.push({
      id: 'surface60-fast-line',
      platform: 'desktop',
      refreshTier: 'standard',
      dtMsHint: dt,
      strokeSize: 2.2,
      ideal,
      cornerTarget: null,
      raw
    });
  }

  // 2. Surface Go 60 Hz slow/medium MPP diagonal with ±0.85 px wobble
  {
    const dt = 1000 / 60;
    const steps = 72;
    const ideal = [];
    const raw = [];
    const cos45 = Math.SQRT1_2;
    const sin45 = Math.SQRT1_2;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const s = 180 * t;
      const x = 80 + s * cos45;
      const y = 80 + s * sin45;
      ideal.push({ x, y });
      const wobble = (i === 0 || i === steps - 1)
        ? 0
        : Math.sin(i * 0.92) * 0.72 + detNoise(2, i) * 0.28;
      raw.push({
        x: x - sin45 * wobble,
        y: y + cos45 * wobble,
        pressure: 0.48 + 0.1 * Math.sin(t * Math.PI),
        tiltX: 18,
        tiltY: 10,
        pointerType: 'pen',
        timeStamp: 2000 + i * dt
      });
    }
    traces.push({
      id: 'surface60-mpp-diagonal',
      platform: 'desktop',
      refreshTier: 'standard',
      dtMsHint: dt,
      strokeSize: 2.2,
      ideal,
      cornerTarget: null,
      raw
    });
  }

  // 3. iPad Pro 240 Hz tight cursive "eo" loops with thicker nib
  {
    const dt = 1000 / 240;
    const steps = 190;
    const ideal = [];
    const raw = [];
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      let x;
      let y;
      if (t <= 0.5) {
        // Loop "e"
        const u = t / 0.5;
        const a = u * Math.PI * 2;
        x = 120 + u * 28 - Math.sin(a) * 11;
        y = 140 - Math.sin(u * Math.PI) * 18 + (1 - Math.cos(a)) * 4;
      } else {
        // Loop "o" connected from "e"
        const u = (t - 0.5) / 0.5;
        const a = -Math.PI * 0.65 + u * Math.PI * 2.15;
        x = 158 + Math.cos(a) * 13 + u * 8;
        y = 142 + Math.sin(a) * 11;
      }
      ideal.push({ x, y });
      const nx = (i === 0 || i === steps - 1) ? 0 : detNoise(3, i) * 0.22;
      const ny = (i === 0 || i === steps - 1) ? 0 : detNoise(4, i) * 0.22;
      raw.push({
        x: x + nx,
        y: y + ny,
        pressure: Math.max(0.2, Math.min(0.92, 0.35 + 0.45 * Math.sin(t * Math.PI) + 0.1 * Math.cos(t * Math.PI * 4))),
        tiltX: -14,
        tiltY: 16,
        pointerType: 'pen',
        timeStamp: 3000 + i * dt
      });
    }
    traces.push({
      id: 'ipad240-cursive-eo',
      platform: 'ios',
      refreshTier: 'promotion',
      dtMsHint: dt,
      strokeSize: 6.0,
      ideal,
      cornerTarget: null,
      raw
    });
  }

  // 4. Sharp 90° L corner at 60 Hz
  {
    const dt = 1000 / 60;
    const ideal = [
      { x: 90, y: 70 },
      { x: 90, y: 185 },
      { x: 215, y: 185 }
    ];
    const cornerTarget = { x: 90, y: 185 };
    const raw = [];
    const leg1 = 20;
    const leg2 = 22;
    let idx = 0;
    for (let i = 0; i <= leg1; i++) {
      const t = i / leg1;
      raw.push({
        x: 90 + (i === 0 || i === leg1 ? 0 : detNoise(5, idx) * 0.25),
        y: 70 + 115 * t,
        pressure: 0.56,
        tiltX: 10,
        tiltY: -8,
        pointerType: 'pen',
        timeStamp: 4000 + idx * dt
      });
      idx++;
    }
    for (let i = 1; i <= leg2; i++) {
      const t = i / leg2;
      raw.push({
        x: 90 + 125 * t,
        y: 185 + (i === leg2 ? 0 : detNoise(6, idx) * 0.25),
        pressure: 0.56,
        tiltX: 10,
        tiltY: -8,
        pointerType: 'pen',
        timeStamp: 4000 + idx * dt
      });
      idx++;
    }
    traces.push({
      id: 'corner-L-60hz',
      platform: 'desktop',
      refreshTier: 'standard',
      dtMsHint: dt,
      strokeSize: 2.4,
      ideal,
      cornerTarget,
      raw
    });
  }

  // 5. Sharp ~28° V reversal at 240 Hz
  {
    const dt = 1000 / 240;
    const apex = { x: 140, y: 210 };
    const start = { x: 110, y: 80 };
    const end = { x: 175, y: 80 };
    const ideal = [start, apex, end];
    const raw = [];
    const leg = 45;
    let idx = 0;
    for (let i = 0; i <= leg; i++) {
      const t = i / leg;
      raw.push({
        x: start.x + (apex.x - start.x) * t + (i === 0 || i === leg ? 0 : detNoise(7, idx) * 0.16),
        y: start.y + (apex.y - start.y) * t + (i === 0 || i === leg ? 0 : detNoise(8, idx) * 0.16),
        pressure: 0.45 + 0.28 * t,
        tiltX: -10,
        tiltY: 12,
        pointerType: 'pen',
        timeStamp: 5000 + idx * dt
      });
      idx++;
    }
    for (let i = 1; i <= leg; i++) {
      const t = i / leg;
      raw.push({
        x: apex.x + (end.x - apex.x) * t + (i === leg ? 0 : detNoise(9, idx) * 0.16),
        y: apex.y + (end.y - apex.y) * t + (i === leg ? 0 : detNoise(10, idx) * 0.16),
        pressure: 0.73 - 0.28 * t,
        tiltX: -10,
        tiltY: 12,
        pointerType: 'pen',
        timeStamp: 5000 + idx * dt
      });
      idx++;
    }
    traces.push({
      id: 'corner-V-240hz',
      platform: 'ios',
      refreshTier: 'promotion',
      dtMsHint: dt,
      strokeSize: 2.8,
      ideal,
      cornerTarget: apex,
      raw
    });
  }

  // 6. Fast entry/exit flick at 60 Hz with pressure ramp-up & drop-off
  {
    const dt = 1000 / 60;
    const steps = 18;
    const ideal = [];
    const raw = [];
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      // Slight acceleration across the flick
      const s = 0.75 * t + 0.25 * t * t;
      const x = 60 + 260 * s;
      const y = 160 - 45 * Math.sin(t * Math.PI * 0.85);
      ideal.push({ x, y });
      let pressure = 0.72;
      if (t < 0.25) pressure = 0.08 + (t / 0.25) * 0.64;
      else if (t > 0.70) pressure = 0.72 * Math.max(0.06, 1 - (t - 0.70) / 0.30);
      raw.push({
        x,
        y: y + (i === 0 || i === steps - 1 ? 0 : detNoise(11, i) * 0.30),
        pressure,
        tiltX: 15,
        tiltY: -10,
        pointerType: 'pen',
        timeStamp: 6000 + i * dt
      });
    }
    traces.push({
      id: 'flick-taper-60hz',
      platform: 'desktop',
      refreshTier: 'standard',
      dtMsHint: dt,
      strokeSize: 3.0,
      ideal,
      cornerTarget: null,
      raw
    });
  }

  return traces;
}

function runTraceBenchmark(trace, params = DEFAULT_PARAMS) {
  const profile = getDeviceProfile(trace.platform);
  const caps = {
    refreshTier: trace.refreshTier,
    pointerMedianDtMs: trace.dtMsHint,
    frameMedianDtMs: trace.dtMsHint
  };
  const pipelineConfig = getInkPipelineConfig();
  const minDist = resolvePreprocessDedupThreshold(profile, caps, {
    scale: params.scale,
    decoupleZoom: pipelineConfig.decoupleZoom !== false,
    enableDedup: pipelineConfig.enableDedup !== false,
    coordSpace: 'page'
  });
  const reboundDist = resolvePreprocessReboundThreshold(profile, caps, {
    scale: params.scale,
    decoupleZoom: pipelineConfig.decoupleZoom !== false,
    enableDedup: pipelineConfig.enableDedup !== false,
    coordSpace: 'page'
  });

  const p0 = trace.raw[0];
  const livePoints = [{ ...p0, speed: 0 }];
  const lastRawAnchor = copyRawAnchorPoint({}, p0);
  const filter = createLiveFilter({
    initialPoint: p0,
    platform: trace.platform,
    caps,
    dtMsHint: trace.dtMsHint,
    pointerType: p0.pointerType,
    coordSpace: 'page',
    baseJitterStrength: params.baseJitterStrength,
    diagonalWobbleStrength: params.diagonalWobbleStrength,
    stabilizerAlgorithm: params.stabilizerAlgorithm,
    committedPoints: livePoints
  });

  const batchOut = [];
  let lagSum = 0;
  let lagCount = 0;

  for (let i = 1; i < trace.raw.length; i++) {
    const rawPt = trace.raw[i];
    const filteredBatch = preprocessInputBatch([rawPt], {
      lastRawAnchor,
      pendingInitialPressure: false,
      minDist,
      reboundDist,
      enableDedup: pipelineConfig.enableDedup !== false,
      enableCentroidMerge: pipelineConfig.enableCentroidMerge !== false,
      out: batchOut
    });
    for (let j = 0; j < filteredBatch.length; j++) {
      const accepted = filter.ingestSample(filteredBatch[j], {
        stabilization: params.stabilization,
        stabilizerAlgorithm: params.stabilizerAlgorithm,
        pressureSmoothing: params.pressureSmoothing,
        scale: params.scale,
        baseJitterStrength: params.baseJitterStrength,
        diagonalWobbleStrength: params.diagonalWobbleStrength,
        pipelineConfig
      });
      if (accepted) {
        livePoints.push(accepted);
        copyRawAnchorPoint(lastRawAnchor, filteredBatch[j]);
        lagSum += dist(accepted.x, accepted.y, rawPt.x, rawPt.y);
        lagCount++;
      }
    }
  }

  const tail = filter.flushPending({
    stabilization: params.stabilization,
    stabilizerAlgorithm: params.stabilizerAlgorithm,
    scale: params.scale,
    decoupleZoom: pipelineConfig.decoupleZoom !== false,
    lastCommittedPoint: livePoints[livePoints.length - 1]
  });
  for (let i = 0; i < tail.length; i++) {
    livePoints.push(tail[i]);
  }

  const smoothed = computePostSmoothedPoints(livePoints, {
    smoothness: params.smoothing,
    algorithm: params.smoothingAlgorithm,
    platform: trace.platform,
    captureScale: params.scale,
    enableDiagonalWobbleFilter: pipelineConfig.enableDiagonalWobbleFilter !== false,
    diagonalWobbleStrength: params.diagonalWobbleStrength,
    enableZoomOutPostSmoothing: pipelineConfig.enableZoomOutPostSmoothing !== false
  });

  const compacted = compactStrokePointsPostWrite(smoothed, {
    captureScale: params.scale,
    strokeSize: trace.strokeSize
  });

  let sqErrSum = 0;
  for (let i = 0; i < compacted.length; i++) {
    const e = distToPolyline(compacted[i].x, compacted[i].y, trace.ideal);
    sqErrSum += e * e;
  }
  const rmsIdealPx = compacted.length > 0 ? Math.sqrt(sqErrSum / compacted.length) : 0;

  const idealEnd = trace.ideal[trace.ideal.length - 1];
  const finalEnd = compacted[compacted.length - 1];
  const endErrPx = dist(finalEnd.x, finalEnd.y, idealEnd.x, idealEnd.y);

  let cornerErrPx = null;
  if (trace.cornerTarget) {
    let bestCorner = Infinity;
    for (let i = 0; i < compacted.length; i++) {
      const d = dist(compacted[i].x, compacted[i].y, trace.cornerTarget.x, trace.cornerTarget.y);
      if (d < bestCorner) bestCorner = d;
    }
    cornerErrPx = bestCorner;
  }

  const widths = compacted.map((pt, i) => {
    const p = Number.isFinite(pt.pressure) ? Math.max(0.05, Math.min(1, pt.pressure)) : 0.5;
    const taper = computeDynamicExitTaper(compacted, i, 'pen', true, compacted.length, params.scale, params.dynamicEntryTaper);
    return Math.max(0.35, trace.strokeSize * (0.35 + 0.65 * Math.pow(p, 0.85)) * taper);
  });
  const geom = buildContinuousInkRibbonGeometry(
    compacted,
    widths,
    params.smoothing,
    trace.platform,
    0.22,
    caps,
    { captureScale: params.scale }
  );
  const knots = countOutlineKnots(geom.outline);

  const entryTaper = computeDynamicExitTaper(compacted, 0, 'pen', true, compacted.length, params.scale, params.dynamicEntryTaper);
  const exitTaper = computeDynamicExitTaper(compacted, compacted.length - 1, 'pen', true, compacted.length, params.scale, params.dynamicEntryTaper);

  const compactPct = smoothed.length > 0
    ? ((smoothed.length - compacted.length) / smoothed.length) * 100
    : 0;

  return {
    id: trace.id,
    platform: trace.platform,
    raw: trace.raw.length,
    live: livePoints.length,
    smoothed: smoothed.length,
    final: compacted.length,
    compactPct: Number(compactPct.toFixed(1)),
    rmsIdealPx: Number(rmsIdealPx.toFixed(3)),
    endErrPx: Number(endErrPx.toFixed(3)),
    cornerErrPx: cornerErrPx == null ? null : Number(cornerErrPx.toFixed(3)),
    liveLagPx: Number((lagCount > 0 ? lagSum / lagCount : 0).toFixed(3)),
    knots,
    entryTaper: Number(entryTaper.toFixed(3)),
    exitTaper: Number(exitTaper.toFixed(3))
  };
}

function formatTable(rows) {
  const headers = [
    'Trace',
    'Raw',
    'Live',
    'Final',
    'Cmp%',
    'RMS(px)',
    'End(px)',
    'Crn(px)',
    'Lag(px)',
    'Knots',
    'Entry',
    'Exit'
  ];
  const data = rows.map((r) => [
    r.id,
    String(r.raw),
    String(r.live),
    String(r.final),
    `${r.compactPct.toFixed(1)}%`,
    r.rmsIdealPx.toFixed(3),
    r.endErrPx.toFixed(3),
    r.cornerErrPx == null ? '-' : r.cornerErrPx.toFixed(3),
    r.liveLagPx.toFixed(3),
    String(r.knots),
    r.entryTaper.toFixed(3),
    r.exitTaper.toFixed(3)
  ]);
  const widths = headers.map((h, col) =>
    Math.max(h.length, ...data.map((row) => row[col].length))
  );
  const pad = (val, w, isLeft) => (isLeft ? val.padEnd(w) : val.padStart(w));
  const line = (vals) => vals.map((v, i) => pad(v, widths[i], i === 0)).join('  ');
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  return [line(headers), sep, ...data.map(line)].join('\n');
}

const runParams = {
  ...DEFAULT_PARAMS,
  dynamicEntryTaper: process.argv.includes('--dynamic-entry')
};
const traces = buildReferenceTraces();
const results = traces.map((t) => runTraceBenchmark(t, runParams));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ params: runParams, results }, null, 2));
} else {
  console.log('InkNote Studio — Reference Trace Benchmark');
  console.log(`Params: stab=${runParams.stabilization} smooth=${runParams.smoothing} algo=${runParams.stabilizerAlgorithm}/${runParams.smoothingAlgorithm} jitter=${runParams.baseJitterStrength} diag=${runParams.diagonalWobbleStrength} dynEntry=${runParams.dynamicEntryTaper}\n`);
  console.log(formatTable(results));
}
