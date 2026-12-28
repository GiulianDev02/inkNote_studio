import test from 'node:test';
import assert from 'node:assert/strict';
import { createNumberMemory } from './recent-number.js';
import { buildSymbolTextBox } from './symbol-text-box.js';

function setup() {
  const page = { strokes: [], textBoxes: [] };
  const memory = createNumberMemory();
  const ink = (x, y, w, h, at, tool = 'pen') => {
    const stroke = { tool, color: '#222', captureScale: 3, points: [{x, y}, {x:x+w, y:y+h}] };
    memory.record(page, stroke, stroke.points, at);
    page.strokes.push(stroke);
    return stroke;
  };
  function digit(stroke, text, partners = []) {
    const [a,b] = stroke.points;
    const plan = memory.plan(page, stroke, partners, text, {
      minX:a.x, minY:a.y, maxX:b.x, maxY:b.y
    });
    const box = buildSymbolTextBox({ symbol: plan.text, bbox: plan.area, id: plan.previous?.id });
    if (plan.previous) page.textBoxes.pop();
    page.textBoxes.push(box);
    page.strokes = page.strokes.filter(x => x !== stroke && x !== plan.separator && !partners.includes(x));
    memory.remember(plan, box);
    return box;
  }
  return { page, memory, ink, digit };
}

test('Delayed replies group leading zeros and preserve typed separator, font, baseline and identity', () => {
  for (const mark of [',','.']) {
    const { ink, page, memory, digit } = setup();
    const a = ink(50, 60, 12, 20, 0);
    const b = ink(66, 62, 12, 18, 800);
    const sep = ink(81, 79, 0, mark === ',' ? 12 : 0, 1700);
    const c = ink(87, 59, 12, 22, 3000);
    const first = digit(a, '0');
    digit(b, '2');
    assert.ok(memory.pending(page, sep));
    const last = digit(c, '5');
    assert.equal(last.text, '02' + mark + '5');
    assert.equal(last.fontSize, first.fontSize);
    assert.equal(last.id, first.id);
    assert.equal(last.y, first.y);
    assert.equal(page.textBoxes.length, 1);
    assert.equal(page.strokes.length, 0);
  }
});

test('A moved, removed or second separator cannot be swallowed by a new digit', () => {
  for (const action of ['move', 'remove', 'repeat', 'other']) {
    const { ink, page, digit } = setup();
    digit(ink(50, 60, 12, 20, 0), '1');
    const sep = ink(65, 80, 1, 4, 200);
    if (action === 'move') sep.points[0].x += 50;
    if (action === 'remove') page.strokes.pop();
    if (action === 'repeat') ink(67, 80, 1, 4, 230);
    if (action === 'other') ink(66, 60, 12, 20, 230);
    assert.equal(digit(ink(70, 60, 12, 20, 300), '5').text, '5');
    assert.equal(page.textBoxes.length, 2);
    assert.equal(page.strokes.includes(sep), action !== 'remove');
  }
});

test('Time, line, spacing, edits, page and tool changes split a number', () => {
  for (const action of ['pause', 'line', 'space', 'edited', 'page', 'tool', 'restore']) {
    const { ink, memory, digit } = setup();
    const box = digit(ink(50, 60, 12, 20, 0), '2');
    if (action === 'edited') box.text = '20';
    if (action === 'page') memory.retainPage({});
    if (action === 'restore') memory.clear();
    const next = ink(action === 'space' ? 100 : 66, action === 'line' ? 95 : 60,
      12, 20, action === 'pause' ? 2000 : 100, action === 'tool' ? 'pencil' : 'pen');
    assert.equal(digit(next, '5').text, '5', action);
  }
});

test('A two-stroke digit joins the same run without counting its partner as a separator', () => {
  const { ink, digit } = setup();
  digit(ink(50, 60, 12, 20, 0), '2');
  const bar = ink(67, 70, 8, 1, 100);
  assert.equal(digit(ink(66, 60, 12, 20, 200), '7', [bar]).text, '27');
});
