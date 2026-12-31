import test from 'node:test';
import assert from 'node:assert/strict';
import { getPageDimensions } from '../../render/canvas-helpers.js';
import { computePageRectAtIndex } from '../../editor/page-layout-geometry.js';
import { computeVisiblePageSubRect } from '../../editor/viewport-compositor-helpers.js';
import { BASE_CSS_PX_PER_MM } from '../../../shared/core/platform.js';
import { cadPageSpace, cadPageView } from './cad-coordinates.js';
import { createInkCadDocument, inkCadMeasurements } from './parametric/inkcad.js';
import { addConstraint, addPoint, addSegment, createSketch } from './parametric/model.js';
import { addWall, wallGeometry } from './parametric/wall-arc.js';
import { previewSketchCalibration } from './parametric/sketch-calibration.js';

const pages = [{ pageId: 'pg_A' }, { pageId: 'pg_B' }];
const state = { pages, activePageIndex: 1, cadScaleDenominator: 100, cadPageScales: { pg_A: 50 } };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b);
function samePoint(actual, expected) {
  near(actual.x, expected.x);
  near(actual.y, expected.y);
}

test('La stessa parete da 4 m misura 80 o 40 mm sul foglio, indipendentemente da unità e pagina attiva', () => {
  const doc = createInkCadDocument();
  const a = addPoint(doc, 1500, 800), b = addPoint(doc, 5500, 800);
  const wall = addSegment(doc, a.id, b.id);
  addConstraint(doc, { type: 'length', seg: wall.id, value: 4000 });
  const before = structuredClone(doc);
  for (const cadUnit of ['mm', 'cm', 'm']) {
    for (const [page, paperMm] of [[pages[0], 80], [pages[1], 40]]) {
      const space = cadPageSpace({ ...state, cadUnit }, page);
      near((space.modelToPage(b).x - space.modelToPage(a).x) / BASE_CSS_PX_PER_MM, paperMm);
      samePoint(space.pageToModel(space.modelToPage(a)), a);
      assert.equal(inkCadMeasurements(doc)[0].actual, 4000);
    }
  }
  assert.deepEqual(doc, before);
});

test('La proiezione coincide con il compositore anche su una pagina parzialmente visibile', () => {
  const vp = { left: 37, top: 80, right: 820, bottom: 800 };
  for (const pageOrientation of ['portrait', 'landscape']) {
    const dims = getPageDimensions(pageOrientation);
    for (const zoom of [0.25, 1, 1.75, 4]) {
      const stepY = (dims.height + 32) * zoom;
      const rect = computePageRectAtIndex(1, {
        originLeft: -28, originTop: 16 - stepY, stepY,
        width: dims.width * zoom, height: dims.height * zoom
      });
      const clip = computeVisiblePageSubRect(rect, vp, dims.width, dims.height);
      const view = cadPageView({ ...state, pageOrientation }, pages[1], rect);
      const point = { x: 382, y: 501 };
      samePoint(view.pageToScreen(point), {
        x: vp.left + clip.ox + clip.sx * point.x,
        y: vp.top + clip.oy + clip.sy * point.y
      });
      samePoint(view.screenToPage({ x: vp.left, y: vp.top }), { x: clip.minX, y: clip.minY });
      near(view.screenRadiusToPage(15) * zoom, 15);
    }
  }
});

test('Pan, zoom frazionario e rotazione hanno un’inversa anche fuori dal foglio e senza usare il DPR', () => {
  const rect = { left: -125, top: 40, width: 992.5, height: 1403.8 };
  for (const angle of [0, Math.PI / 2, -0.65, Math.PI]) {
    const view = cadPageView({ ...state, dpr: 3 }, pages[0], rect, angle);
    for (const p of [{ x: 0, y: 0 }, { x: -700, y: 2300 }, { x: 12000, y: -320.22 }]) {
      samePoint(view.screenToModel(view.modelToScreen(p)), p);
      samePoint(view.modelToScreen(view.screenToModel(p)), p);
    }
  }
  const quarter = cadPageView(state, pages[0], rect, Math.PI / 2);
  samePoint(quarter.pageToScreen({ x: 794, y: 1123 / 2 }),
    { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 + rect.width / 2 });
  for (const bad of [null, { ...rect, width: 0 }, { ...rect, height: -1 }, { ...rect, left: NaN }]) {
    assert.equal(cadPageView(state, pages[0], bad), null);
  }
  assert.equal(cadPageView(state, pages[0], rect, Infinity), null);
});

test('La prima misura calibra solo la selezione, conserva il primo estremo, gli archi e le letture di controllo', () => {
  const sketch = createSketch();
  const a = addPoint(sketch, 30, 50), b = addPoint(sketch, 230, 50), c = addPoint(sketch, 230, 150);
  addSegment(sketch, a.id, b.id);
  addWall(sketch, b.id, c.id, 25, 'below');
  addConstraint(sketch, { type: 'diagonal', p1: a.id, p2: c.id, value: 222, weight: -1 });
  const before = structuredClone(sketch);
  const space = cadPageSpace(state, pages[0]);
  const reading = { p1: a.id, p2: b.id, lengthMm: 4000 };
  const doc = previewSketchCalibration(sketch, space, reading);
  samePoint(space.modelToPage(doc.points[0]), a);
  near(doc.points[1].x - doc.points[0].x, 4000);
  const wall = wallGeometry(doc, doc.arcs[0]);
  near(wall.chord, 2000);
  near(wall.sagitta, 500);
  near(wall.radius, 1250);
  near(inkCadMeasurements(doc)[0].observed, 222 * space.mmPerPagePx);
  assert.deepEqual(sketch, before);
  assert.deepEqual(state.cadPageScales, { pg_A: 50 });
  assert.equal(previewSketchCalibration(doc, space, reading), null);
  for (const change of [{ p2: a.id }, { p1: 'missing' }, { lengthMm: 0 }, { lengthMm: NaN }]) {
    assert.equal(previewSketchCalibration(sketch, space, { ...reading, ...change }), null);
  }
  addConstraint(sketch, { type: 'length', seg: sketch.segments[0].id, value: 200 });
  assert.equal(previewSketchCalibration(sketch, space, reading), null);
});
