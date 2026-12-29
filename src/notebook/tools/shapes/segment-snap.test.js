import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OSNAP_RADIUS_SCREEN_PX,
  resolveSegmentSnapRadiusPage,
  extractShapeSnapTargets,
  findBestSegmentSnapPoint,
  snapEndpointsToTargets,
  formatSnapBadgeSuffix
} from './segment-snap.js';

function makeLineStroke(x1, y1, x2, y2, isShape = true, count = 8) {
  const points = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    points.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, pressure: 0.5 });
  }
  return { tool: 'pen', isShape, smoothing: 0, points };
}

function makePolygonStroke(vertices, isShape = true) {
  const points = [];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const steps = 6;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      points.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, pressure: 0.5 });
    }
  }
  points.push({ x: vertices[0].x, y: vertices[0].y, pressure: 0.5 });
  return { tool: 'pen', isShape, smoothing: 0, points };
}

function makeEllipseStroke(cx, cy, rx, ry, isShape = true, segments = 32) {
  const points = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, pressure: 0.5 });
  }
  return { tool: 'pen', isShape, smoothing: 0, points };
}

describe('segment-snap (AutoCAD OSNAP)', () => {
  it('computes zoom-invariant snap radius clamped between 4 and 36 page px', () => {
    assert.equal(resolveSegmentSnapRadiusPage(1), DEFAULT_OSNAP_RADIUS_SCREEN_PX);
    assert.equal(resolveSegmentSnapRadiusPage(2, 12), 6);
    assert.equal(resolveSegmentSnapRadiusPage(5, 12), 4);
    assert.equal(resolveSegmentSnapRadiusPage(0.25, 12), 36);
  });

  it('extracts endpoints and midpoints from lines and geometric shapes only', () => {
    const line = makeLineStroke(10, 20, 110, 20);
    const tri = makePolygonStroke([
      { x: 200, y: 100 },
      { x: 300, y: 100 },
      { x: 250, y: 200 }
    ]);
    const rect = makePolygonStroke([
      { x: 400, y: 50 },
      { x: 520, y: 50 },
      { x: 520, y: 150 },
      { x: 400, y: 150 }
    ]);
    const circle = makeEllipseStroke(100, 250, 40, 40);
    const freehandLine = makeLineStroke(10, 300, 200, 300, false);
    const mathCurve = {
      tool: 'pen',
      isShape: true,
      points: [
        { x: 0, y: 0 }, { x: 20, y: 40 }, { x: 0, y: 80 }, { x: 40, y: 80 }
      ]
    };

    const targets = extractShapeSnapTargets([line, tri, rect, circle, freehandLine, mathCurve]);
    const endpoints = targets.filter(t => t.type === 'endpoint');
    const midpoints = targets.filter(t => t.type === 'midpoint');
    const centers = targets.filter(t => t.type === 'center');

    // Line: 2 ends + 1 mid; Tri: 3 ends + 3 mids; Rect: 4 ends + 4 mids; Circle: 4 cardinals + 1 center + 0 mids
    assert.equal(endpoints.length, 2 + 3 + 4 + 4);
    assert.equal(midpoints.length, 1 + 3 + 4);
    assert.equal(centers.length, 1);

    assert.ok(endpoints.some(t => Math.hypot(t.x - 10, t.y - 20) < 0.5));
    assert.ok(midpoints.some(t => Math.hypot(t.x - 60, t.y - 20) < 0.5));
    assert.ok(endpoints.some(t => Math.hypot(t.x - 140, t.y - 250) < 1));
    assert.ok(centers.some(t => Math.hypot(t.x - 100, t.y - 250) < 0.5));
    assert.ok(!targets.some(t => Math.hypot(t.x - 10, t.y - 300) < 1));
  });

  it('respects excludeStroke and snap mode flags', () => {
    const lineA = makeLineStroke(0, 0, 100, 0);
    const lineB = makeLineStroke(200, 0, 300, 0);
    const excl = extractShapeSnapTargets([lineA, lineB], { excludeStroke: lineA });
    assert.ok(!excl.some(t => t.x < 150));
    assert.equal(excl.length, 3);

    const onlyEnd = extractShapeSnapTargets([lineA], { snapEndpoints: true, snapMidpoints: false });
    assert.equal(onlyEnd.length, 2);
    assert.ok(onlyEnd.every(t => t.type === 'endpoint'));

    const onlyMid = extractShapeSnapTargets([lineA], { snapEndpoints: false, snapMidpoints: true });
    assert.equal(onlyMid.length, 1);
    assert.equal(onlyMid[0].type, 'midpoint');

    assert.deepEqual(extractShapeSnapTargets([lineA], { snapEndpoints: false, snapMidpoints: false }), []);

    const circle = makeEllipseStroke(150, 200, 50, 50);
    const onlyCenter = extractShapeSnapTargets([circle], {
      snapEndpoints: false,
      snapMidpoints: false,
      snapCenters: true
    });
    assert.equal(onlyCenter.length, 1);
    assert.equal(onlyCenter[0].type, 'center');
    assert.ok(Math.hypot(onlyCenter[0].x - 150, onlyCenter[0].y - 200) < 0.5);
    assert.equal(extractShapeSnapTargets([circle], {
      snapEndpoints: true,
      snapMidpoints: true,
      snapCenters: false
    }).filter(t => t.type === 'center').length, 0);
  });

  it('prioritizes endpoint over midpoint within radius and honors toggles', () => {
    const targets = [
      { x: 100, y: 100, type: 'midpoint' },
      { x: 108, y: 100, type: 'endpoint' }
    ];
    // Closer to midpoint (100,100), but endpoint (108,100) is still within radius 12 -> endpoint wins
    const hit = findBestSegmentSnapPoint({ x: 101, y: 100 }, targets, {
      radius: 12,
      snapEndpoints: true,
      snapMidpoints: true
    });
    assert.ok(hit);
    assert.equal(hit.type, 'endpoint');
    assert.equal(hit.x, 108);

    // Disable endpoints -> midpoint is chosen
    const midHit = findBestSegmentSnapPoint({ x: 101, y: 100 }, targets, {
      radius: 12,
      snapEndpoints: false,
      snapMidpoints: true
    });
    assert.ok(midHit);
    assert.equal(midHit.type, 'midpoint');
    assert.equal(midHit.x, 100);

    // Outside radius -> null
    assert.equal(findBestSegmentSnapPoint({ x: 130, y: 100 }, targets, { radius: 12 }), null);
    // Both disabled -> null
    assert.equal(findBestSegmentSnapPoint({ x: 100, y: 100 }, targets, {
      radius: 12,
      snapEndpoints: false,
      snapMidpoints: false
    }), null);

    // Center priority: endpoint > center > midpoint
    const mixed = [
      { x: 100, y: 100, type: 'midpoint' },
      { x: 105, y: 100, type: 'center' }
    ];
    const centerWin = findBestSegmentSnapPoint({ x: 100, y: 100 }, mixed, { radius: 12 });
    assert.equal(centerWin?.type, 'center');
    mixed.push({ x: 109, y: 100, type: 'endpoint' });
    const endWin = findBestSegmentSnapPoint({ x: 100, y: 100 }, mixed, { radius: 12 });
    assert.equal(endWin?.type, 'endpoint');
  });

  it('snaps line endpoints independently and guards against collapsing short lines', () => {
    const targets = [
      { x: 50, y: 50, type: 'endpoint' },
      { x: 200, y: 50, type: 'midpoint' }
    ];
    const snapped = snapEndpointsToTargets(
      { x: 54, y: 53 },
      { x: 197, y: 47 },
      targets,
      { radius: 12, snapEndpoints: true, snapMidpoints: true }
    );
    assert.equal(snapped.changed, true);
    assert.deepEqual(snapped.start, { x: 50, y: 50 });
    assert.deepEqual(snapped.end, { x: 200, y: 50 });
    assert.equal(snapped.startSnap.type, 'endpoint');
    assert.equal(snapped.endSnap.type, 'midpoint');

    // Guard against both endpoints collapsing to the same target on a >=10px line
    const collapseTargets = [{ x: 100, y: 100, type: 'endpoint' }];
    const guarded = snapEndpointsToTargets(
      { x: 96, y: 100 },
      { x: 109, y: 100 },
      collapseTargets,
      { radius: 12, snapEndpoints: true, snapMidpoints: true }
    );
    assert.equal(guarded.changed, true);
    assert.deepEqual(guarded.start, { x: 100, y: 100 });
    assert.deepEqual(guarded.end, { x: 109, y: 100 });
    assert.equal(guarded.endSnap, null);
  });

  it('formats badge suffixes cleanly', () => {
    assert.equal(formatSnapBadgeSuffix(null), '');
    assert.equal(formatSnapBadgeSuffix({ type: 'endpoint' }), ' · Estremo');
    assert.equal(formatSnapBadgeSuffix({ type: 'center' }), ' · Centro');
    assert.equal(formatSnapBadgeSuffix({ type: 'midpoint' }), ' · Medio');
  });
});
