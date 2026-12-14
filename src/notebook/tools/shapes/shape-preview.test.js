import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../../../shared/core/state.js';
import {
  computePendingLineHandleMetrics,
  drawPendingShape
} from './shape-preview.js';

function createMockPreviewContext() {
  const ops = [];
  let inBadgePath = false;
  return {
    ops,
    lineCap: '',
    lineJoin: '',
    globalCompositeOperation: '',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    lineDashOffset: 0,
    font: '',
    textAlign: '',
    textBaseline: '',
    save() { ops.push({ type: 'save' }); },
    restore() { ops.push({ type: 'restore' }); },
    setLineDash(dash) { ops.push({ type: 'setLineDash', dash: [...dash] }); },
    beginPath() {
      inBadgePath = false;
      ops.push({ type: 'beginPath' });
    },
    moveTo(x, y) {
      inBadgePath = true;
      ops.push({ type: 'moveTo', x, y });
    },
    lineTo(x, y) { ops.push({ type: 'lineTo', x, y }); },
    arcTo() { inBadgePath = true; },
    quadraticCurveTo() { inBadgePath = true; },
    closePath() {},
    arc(x, y, radius, startAngle, endAngle) {
      ops.push({ type: 'arc', x, y, radius, startAngle, endAngle });
    },
    stroke() {
      ops.push({
        type: 'stroke',
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth
      });
    },
    fill() {
      ops.push({
        type: 'fill',
        fillStyle: this.fillStyle,
        inBadgePath
      });
    },
    measureText(text) {
      return { width: String(text).length * 7 };
    },
    fillText(text, x, y) {
      ops.push({ type: 'fillText', text, x, y });
    }
  };
}

describe('shape-preview: compact zoom-compensated hollow line endpoint handles', () => {
  afterEach(() => {
    state.pendingShape = null;
  });

  it('keeps endpoint handle visual size compact and constant across zoom levels', () => {
    const m1 = computePendingLineHandleMetrics(1);
    const m2 = computePendingLineHandleMetrics(2.5);
    const m4 = computePendingLineHandleMetrics(4);

    assert.equal(m1.radius, 4.0);
    assert.ok(Math.abs(m2.radius * 2.5 - 4.0) < 1e-9);
    assert.ok(Math.abs(m4.radius * 4 - 4.0) < 1e-9);
    assert.ok(m1.strokeWidth <= 1.6);
    assert.ok(m2.strokeWidth * 2.5 <= 1.6);

    // Clamped at extreme zoom-out and zoom-in
    const mOut = computePendingLineHandleMetrics(0.2);
    assert.equal(mOut.scale, 0.5);
    assert.equal(mOut.radius, 8.0);
    const mIn = computePendingLineHandleMetrics(16);
    assert.equal(mIn.scale, 8);
    assert.equal(mIn.radius, 0.5);
  });

  it('draws hollow transparent rings without opaque center fill and resets dashed line patterns', () => {
    state.pendingShape = {
      tool: 'pen',
      color: '#111111',
      size: 2,
      style: 'dashed',
      start: { x: 100, y: 200 },
      end: { x: 300, y: 200 },
      _snapAxis: 'h'
    };

    const ctx = createMockPreviewContext();
    drawPendingShape(ctx, false, { scale: 2 });

    const arcs = ctx.ops.filter(op => op.type === 'arc');
    assert.equal(arcs.length, 2);
    assert.deepEqual({ x: arcs[0].x, y: arcs[0].y }, { x: 100, y: 200 });
    assert.deepEqual({ x: arcs[1].x, y: arcs[1].y }, { x: 300, y: 200 });
    assert.equal(arcs[0].radius, 2.0, 'at 2x zoom logical radius halves to stay 4px on screen');

    // No solid white fill on the handle arcs
    const solidWhiteFills = ctx.ops.filter(
      op => op.type === 'fill' && String(op.fillStyle).toLowerCase() === '#ffffff'
    );
    assert.equal(solidWhiteFills.length, 0, 'endpoint rings must stay hollow so the tip target remains visible');

    // Solid dash reset before handles even when line style is dashed
    const dashResets = ctx.ops.filter(op => op.type === 'setLineDash' && op.dash.length === 0);
    assert.ok(dashResets.length >= 1, 'line dash must be reset before drawing endpoint rings');

    // Snapped ring uses emerald accent with white contrast halo
    const ringStrokes = ctx.ops.filter(
      op => op.type === 'stroke' && (op.strokeStyle === '#10b981' || op.strokeStyle === 'rgba(255, 255, 255, 0.92)')
    );
    assert.equal(ringStrokes.length, 4);
  });
});
