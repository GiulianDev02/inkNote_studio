import './demo-overlay.css';
import { angleSuffix, fromRadians, toRadians } from '../cad-angle.js';
import { appendProposal, createSurvey, surveyMarkup } from './survey.js';
import {
  cloneSketch, createSketch, addPoint, addSegment, addConstraint, removeConstraint,
  getPoint, getSegment, segmentLength, segmentAngle,
  findNearestPoint, findSegmentsAtPoint, distancePointToSegment,
  inferOrthogonalConstraint, createSampleBracketSketch, createSampleAngleSketch
} from './model.js';
import { solveSketch, updateConstraintValue, trySketchEdit, beginSketchDrag } from './solver.js';
import { computeCornerFillet, applyCornerFillet } from './fillet.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let activeOverlay = null;

function buildMarkup(showCloseButton) {
  const closeHtml = showCloseButton
    ? `<button type="button" class="cp-close-btn" data-role="closeOverlay" aria-label="Chiudi demo parametrica">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
        <span>Chiudi</span>
      </button>`
    : '';
  return `
  <div class="cp-canvas-wrap">
    <svg class="cp-stage" data-role="stage" aria-label="Sandbox CAD parametrico"></svg>
  </div>

  ${surveyMarkup}
  <div class="cp-hud-top">
    <div class="cp-hud-pill">
      <div class="cp-brand"><span class="cp-brand-dot"></span>Solver Parametrico <span class="cp-brand-tag">bozza</span></div>
      <span class="cp-tb-sep cp-tb-sep--sm"></span>
      <button type="button" class="cp-seg-btn active" data-preset="bracket">Staffa a L</button>
      <button type="button" class="cp-seg-btn" data-preset="angle">Angolo</button>
      <button type="button" class="cp-seg-btn" data-preset="empty">Vuoto</button>
    </div>

    <div class="cp-hud-right">
      <select class="cp-angle-unit" data-role="angleUnit" aria-label="Unità angolari">
        <option value="deg">360°</option>
        <option value="gon">400 gon</option>
      </select>
      <div class="cp-hud-pill" data-role="statusPill" role="status">
        <span class="cp-status-dot" data-role="statusDot"></span>
        <span data-role="statusText">Pronto</span>
        <span class="cp-status-meta" data-role="statusMeta"></span>
      </div>
      ${closeHtml}
    </div>
  </div>

  <div class="cp-conflict-bar" data-role="conflictBar" role="alert">
    <span class="cp-status-dot conflict"></span>
    <span data-role="conflictText">Conflitto vincoli: geometria precedente mantenuta</span>
    <button type="button" data-role="conflictFixBtn">Modifica</button>
    <button type="button" data-role="conflictDismissBtn">Chiudi</button>
  </div>

  <div class="cp-hint-chip" data-role="hintChip">Trascina un vertice o tocca una quota per modificarla</div>

  <form class="cp-editor-card" data-role="editorCard" autocomplete="off">
    <div class="cp-ed-head">
      <div class="cp-ed-title" data-role="edTitle">Lunghezza</div>
      <span class="cp-ed-sub" data-role="edSub">Modifica valore</span>
      <button type="button" class="cp-ed-close" data-role="edClose" aria-label="Chiudi">×</button>
    </div>
    <div class="cp-ed-main">
      <label class="cp-ed-input-wrap">
        <input type="text" data-role="edInput" inputmode="none" aria-label="Valore">
        <span class="cp-ed-unit" data-role="edUnit">mm</span>
      </label>
      <button type="submit" class="cp-ed-apply">Applica</button>
    </div>
    <div class="cp-ed-presets" data-role="edPresets"></div>
    <div class="cp-ed-keypad" data-role="edKeypad"></div>
  </form>

  <nav class="cp-toolbar-bottom" aria-label="Strumenti schizzo parametrico">
    <button type="button" class="cp-tool-btn" data-tool="ink">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 16C6 9 10 5 10 8S5 21 11 16S15 12 16 15Q17 18 21 13"/></svg>
      <span>Schizzo</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="straighten">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 8Q7 2 12 7T21 6M3 17h18"/><circle cx="3" cy="17" r="1.5"/><circle cx="21" cy="17" r="1.5"/></svg>
      <span>Raddrizza</span>
    </button>
    <button type="button" class="cp-tool-btn active" data-tool="move">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3l14 9-6 1.5L9.5 20z"/></svg>
      <span>Sposta</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="line">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/><path d="M6.5 17.5l11-11"/></svg>
      <span>Linea</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="dim">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5v14M20 5v14M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/></svg>
      <span>Quota</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="fillet">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h6a9 9 0 0 1 9 9v5"/><path d="M12 12l4.5-4.5" stroke-dasharray="2 2"/></svg>
      <span>Raccordo</span>
    </button>
    <span class="cp-tb-sep"></span>
    <button type="button" class="cp-tool-btn" data-tool="hv">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 12h16M12 4v16" opacity=".4"/><path d="M5 17h14"/></svg>
      <span>H / V</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="perp">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 19h16M12 19V5"/></svg>
      <span>Perpend.</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="parallel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 19L12 5M12 19L20 5"/></svg>
      <span>Parallelo</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="pin">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M8 4h8l-1 6 3 4H6l3-4z"/></svg>
      <span>Fissa</span>
    </button>
    <span class="cp-tb-sep"></span>
    <button type="button" class="cp-tool-btn" data-role="undoBtn" disabled>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>
      <span>Annulla</span>
    </button>
  </nav>`;
}

export function mountParametricDemo(parent, { onClose = null, showCloseButton = Boolean(onClose), angleUnit = 'deg', onAngleUnit = null } = {}) {
  const root = document.createElement('div');
  root.className = 'cad-param-overlay';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Demo CAD parametrico');
  root.innerHTML = buildMarkup(showCloseButton);
  parent.appendChild(root);

  const q = role => root.querySelector(`[data-role="${role}"]`);
  const stage = q('stage');
  const statusDot = q('statusDot');
  const statusText = q('statusText');
  const statusMeta = q('statusMeta');
  const hintChip = q('hintChip');
  const conflictBar = q('conflictBar');
  const conflictText = q('conflictText');
  const conflictFixBtn = q('conflictFixBtn');
  const conflictDismissBtn = q('conflictDismissBtn');
  const undoBtn = q('undoBtn');
  const closeOverlayBtn = q('closeOverlay');

  const editorCard = q('editorCard');
  const edTitle = q('edTitle');
  const edSub = q('edSub');
  const edInput = q('edInput');
  const edUnit = q('edUnit');
  const edPresets = q('edPresets');
  const edKeypad = q('edKeypad');
  const edClose = q('edClose');

  let sketch = null;
  let lastSolve = { status: 'ok', dof: 0, conflicts: [], elapsedMs: 0 };
  let history = [];
  let tool = 'move';
  let dragState = null;
  let lineStart = null;
  let lineCursor = null;
  let firstSeg = null;
  let hover = { pointId: null, segId: null, cornerId: null };
  let editorCtx = null;
  let activeConflicts = new Set();
  let lastConflictCtx = null;
  let frame = 0;
  let target = null;
  let pointer = null;

  const svgEl = (tag, attrs = {}, container = null) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (container) container.appendChild(el);
    return el;
  };

  const fmt = (v, dec = 1) => Number(v).toFixed(dec).replace(/\.0+$/, '').replace('.', ',');
  const parseNum = s => Number(String(s).trim().replace(',', '.'));

  const survey = createSurvey({
    q, svgEl, stage, getAngleUnit: () => angleUnit, render,
    exit: () => setTool('ink'),
    apply(proposal, remainder) {
      if (!change(draft => appendProposal(draft, proposal), 'Conversione non riuscita. Schizzo invariato.')) return;
      survey.ink = remainder;
      setTool('dim');
    }
  });

  q('angleUnit').value = angleUnit;
  q('angleUnit').onchange = e => {
    const previousUnit = angleUnit;
    angleUnit = e.target.value;
    onAngleUnit?.(angleUnit);
    survey.updateControls();
    if (editorCtx?.type === 'angle') {
      const c = editorCtx.pending || sketch.constraints.find(item => item.id === editorCtx.constraintId);
      const pending = !!editorCtx.pending;
      const original = edInput.value === editorCtx.display ? editorCtx.original
        : toRadians(parseNum(edInput.value), previousUnit);
      openConstraintEditor(c, pending);
      if (Number.isFinite(original)) {
        editorCtx.original = original;
        edInput.value = editorCtx.display = fmt(fromRadians(original, angleUnit), 4);
      }
    }
    render();
  };

  function pushUndo(previous) {
    history.push({ sketch: previous, ink: survey.ink });
    if (history.length > 40) history.shift();
    undoBtn.disabled = history.length === 0;
  }

  function change(edit, message, retry = null, dimension = false) {
    const before = cloneSketch(sketch);
    const result = dimension ? edit(sketch) : trySketchEdit(sketch, edit);
    lastSolve = result;
    if (!result.converged) {
      updateStatus();
      showConflict(message, result.conflicts, retry);
      return;
    }
    pushUndo(before);
    if (dimension) {
      const metrics = solveSketch(sketch, { dryRun: true });
      lastSolve = { ...metrics, elapsedMs: result.elapsedMs + metrics.elapsedMs };
    }
    hideConflict();
    closeEditor();
    updateStatus();
    return true;
  }

  function undo() {
    cancelGesture();
    if (tool === 'straighten') { setTool('ink'); return; }
    if (!history.length) return;
    const previous = history.pop();
    sketch = previous.sketch;
    survey.ink = previous.ink;
    undoBtn.disabled = history.length === 0;
    closeEditor();
    hideConflict();
    firstSeg = null;
    lineStart = null;
    lastSolve = solveSketch(sketch, { softAnchor: true });
    activeConflicts = new Set(lastSolve.conflicts);
    updateStatus();
    render();
  }

  function setHint(msg) { hintChip.textContent = msg; }

  function showConflict(msg, ids = [], retryCtx = null) {
    activeConflicts = new Set(ids);
    lastConflictCtx = retryCtx;
    conflictText.textContent = msg;
    conflictFixBtn.hidden = !retryCtx;
    conflictBar.classList.add('show');
    render();
  }

  function hideConflict() {
    if (lastSolve.status === 'conflict') {
      lastSolve = solveSketch(sketch, { dryRun: true });
      updateStatus();
    }
    activeConflicts.clear();
    lastConflictCtx = null;
    conflictBar.classList.remove('show');
  }

  function loadPreset(name) {
    cancelGesture();
    history = [];
    survey.ink = [];
    if (tool === 'straighten') setTool('ink');
    undoBtn.disabled = true;
    closeEditor();
    hideConflict();
    firstSeg = null;
    lineStart = null;
    const rect = root.getBoundingClientRect();
    const vw = rect.width || window.innerWidth;
    const vh = rect.height || window.innerHeight;
    const cx = Math.max(160, Math.round(vw * 0.5 - 130));
    const cy = Math.max(280, Math.round(vh * 0.5 + 110));
    if (name === 'bracket') sketch = createSampleBracketSketch(cx, cy);
    else if (name === 'angle') sketch = createSampleAngleSketch(cx, cy);
    else sketch = createSketch();
    lastSolve = solveSketch(sketch, { softAnchor: true });
    activeConflicts = new Set(lastSolve.conflicts);
    root.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === name));
    updateStatus();
    render();
  }

  function setTool(next) {
    cancelGesture();
    hideConflict();
    if (editorCtx) closeEditor();
    tool = next;
    root.classList.toggle('cp-in-survey', next === 'ink' || next === 'straighten');
    root.classList.toggle('cp-in-preview', next === 'straighten');
    survey.activate(next === 'straighten');
    lineStart = null;
    lineCursor = null;
    firstSeg = null;
    root.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === next));
    stage.style.cursor = ['line', 'ink', 'straighten'].includes(next) ? 'crosshair' : 'default';
    const hints = {
      ink: 'Disegna a mano libera, poi scegli Raddrizza',
      straighten: 'Tocca una linea per escluderla o reinserirla · Arancione: incerta',
      move: 'Trascina un vertice per testare il solver · Tocca una quota o badge H/V',
      line: 'Tocca e trascina per aggiungere segmenti (snap + H/V automatici)',
      dim: 'Tocca un segmento per la lunghezza o un vertice condiviso per l’angolo',
      fillet: 'Tocca uno spigolo condiviso per creare un raccordo tangente',
      hv: 'Tocca un segmento per aggiungere o togliere il vincolo Orizzontale / Verticale',
      perp: 'Tocca due segmenti per renderli perpendicolari',
      parallel: 'Tocca due segmenti per renderli paralleli',
      pin: 'Tocca un punto per fissarlo o sbloccarlo sul foglio'
    };
    setHint(hints[next] || '');
    render();
  }

  function updateStatus() {
    const s = lastSolve;
    statusDot.className = 'cp-status-dot' + (s.status === 'conflict' ? ' conflict' : s.status === 'redundant' ? ' redundant' : '');
    if (s.status === 'conflict') statusText.textContent = 'Conflitto vincoli';
    else if (s.status === 'redundant') statusText.textContent = 'Ridondante';
    else if (s.dof === 0) statusText.textContent = 'Vincolato';
    else statusText.textContent = `Libero (${s.dof} gdl)`;
    statusMeta.textContent = `· ${s.elapsedMs.toFixed(1).replace('.', ',')} ms`;
  }

  function findNearestSegment(x, y, radius = 14) {
    let best = null;
    let bestD = radius;
    for (const seg of sketch.segments) {
      const a = getPoint(sketch, seg.p1);
      const b = getPoint(sketch, seg.p2);
      if (!a || !b) continue;
      const { dist } = distancePointToSegment(x, y, a, b);
      if (dist <= bestD) { best = seg; bestD = dist; }
    }
    return best;
  }

  function findNearestCorner(x, y, radius = 28) {
    let best = null;
    let bestD = radius;
    for (const p of sketch.points) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d > bestD) continue;
      const segs = findSegmentsAtPoint(sketch, p.id);
      if (segs.length >= 2) {
        const preview = computeCornerFillet(sketch, segs[0].id, segs[1].id, 24);
        if (preview) {
          best = { point: p, segA: segs[0], segB: segs[1], preview };
          bestD = d;
        }
      }
    }
    return best;
  }

  function getPointerPos(e) {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function buildKeypad() {
    edKeypad.innerHTML = '';
    for (const k of '12345⌫67890,') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = k;
      if (k === '⌫' || k === ',') btn.className = 'accent';
      btn.addEventListener('pointerdown', e => e.preventDefault());
      btn.onclick = () => {
        if (k === '⌫') edInput.value = edInput.value.slice(0, -1);
        else if (k === ',' && edInput.value.includes(',')) return;
        else edInput.value += k;
        edInput.focus({ preventScroll: true });
      };
      edKeypad.appendChild(btn);
    }
  }
  buildKeypad();

  function openConstraintEditor(c, pending = false) {
    if (pointer != null) return;
    const isAngle = c.type === 'angle';
    const isRadius = c.type === 'radius';
    const currentVal = isAngle ? fromRadians(c.value, angleUnit) : c.value;
    editorCtx = { kind: 'constraint', constraintId: c.id, type: c.type, pending: pending ? c : null };
    edTitle.innerHTML = isAngle
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19h16M4 19L16 7"/><path d="M11 19a7 7 0 0 0-2-5"/></svg>Angolo`
      : isRadius
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a9 9 0 0 1 9 9v5"/></svg>Raggio`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 5v14m18-14v14M3 12h18"/></svg>Lunghezza`;
    edSub.textContent = pending ? 'Nuova quota' : 'Modifica valore';
    edUnit.textContent = isAngle ? angleSuffix(angleUnit).trim() : 'mm';
    edInput.value = fmt(currentVal, 4);
    editorCtx.display = edInput.value;
    editorCtx.original = c.value;
    edPresets.innerHTML = '';
    const chips = isAngle ? (angleUnit === 'gon' ? [25, 50, 75, 100, 150] : [30, 45, 60, 90, 120]) : isRadius ? [10, 15, 25, 40] : [100, 150, 220, 300];
    for (const v of chips) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-ed-chip' + (Math.abs(currentVal - v) < 0.5 ? ' active' : '');
      b.textContent = isAngle ? `${v}${angleSuffix(angleUnit)}` : (isRadius ? `R${v}` : `${v}`);
      b.onclick = () => { edInput.value = String(v); editorCard.requestSubmit(); };
      edPresets.appendChild(b);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'cp-ed-chip danger';
    del.textContent = 'Rimuovi';
    del.onclick = () => change(draft => removeConstraint(draft, c.id), 'Impossibile rimuovere la quota');
    if (!pending) edPresets.appendChild(del);
    editorCard.classList.add('show');
  }

  function openFilletEditor(corner) {
    const initR = Math.min(28, Math.round(corner.preview.maxRadius * 0.6));
    editorCtx = {
      kind: 'fillet',
      cornerId: corner.preview.cornerId,
      segAId: corner.segA.id,
      segBId: corner.segB.id,
      radius: Math.max(5, initR)
    };
    edTitle.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a9 9 0 0 1 9 9v5"/></svg>Raccordo`;
    edSub.textContent = 'Trascina o imposta';
    edUnit.textContent = 'mm';
    edInput.value = fmt(editorCtx.radius, 0);
    edPresets.innerHTML = '';
    for (const r of [10, 18, 28, 40]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-ed-chip' + (Math.abs(editorCtx.radius - r) < 1 ? ' active' : '');
      b.textContent = `R${r}`;
      b.onclick = () => {
        editorCtx.radius = r;
        edInput.value = String(r);
        render();
        applyActiveFillet(r);
      };
      edPresets.appendChild(b);
    }
    editorCard.classList.add('show');
    render();
  }

  function closeEditor() {
    editorCtx = null;
    editorCard.classList.remove('show');
    render();
  }

  function applyActiveFillet(radiusVal) {
    if (!editorCtx || editorCtx.kind !== 'fillet') return;
    const preview = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, radiusVal);
    if (!preview) return;
    if (radiusVal > preview.maxRadius) {
      showConflict('Raggio massimo disponibile ' + fmt(preview.maxRadius, 2) + ' mm');
      return;
    }
    const { segAId, segBId } = editorCtx;
    change(draft => !!applyCornerFillet(draft, segAId, segBId, radiusVal),
      'Raccordo incompatibile con i vincoli del vertice o dei segmenti');
  }

  edClose.onclick = () => { hideConflict(); closeEditor(); };
  editorCard.addEventListener('submit', e => {
    e.preventDefault();
    if (!editorCtx || pointer != null) return;
    const num = parseNum(edInput.value);
    if (!Number.isFinite(num) || num <= 0) return;
    if (editorCtx.kind === 'fillet') {
      applyActiveFillet(num);
      return;
    }
    const { pending, constraintId, original, display } = editorCtx;
    const c = pending || sketch.constraints.find(item => item.id === constraintId);
    if (!c) return;
    const nextVal = edInput.value === display ? original : c.type === 'angle' ? toRadians(num, angleUnit) : num;
    const message = 'Quota incompatibile, disegno invariato';
    if (pending) {
      change(draft => {
        const created = addConstraint(draft, c);
        return updateConstraintValue(draft, created.id, nextVal, 10).converged;
      }, message, { c, pending: true });
    } else {
      change(targetSketch => updateConstraintValue(targetSketch, c.id, nextVal, 10), message, { c }, true);
    }
  });

  conflictDismissBtn.onclick = () => { hideConflict(); render(); };
  conflictFixBtn.onclick = () => {
    if (lastConflictCtx) openConstraintEditor(lastConflictCtx.c, lastConflictCtx.pending);
  };

  function moveVertex() {
    frame = 0;
    if (!dragState?.session || !target) return;
    const res = dragState.session.move(target.x, target.y);
    target = null;
    lastSolve = res.converged ? { ...dragState.status, elapsedMs: res.elapsedMs } : res;
    activeConflicts = new Set(res.conflicts);
    updateStatus();
    render();
  }

  function endGesture(cancel) {
    cancelAnimationFrame(frame);
    frame = 0;
    if (dragState?.survey) survey.finish(cancel, () => pushUndo(cloneSketch(sketch)));
    if (dragState?.session) {
      if (!cancel) moveVertex();
      if (dragState.session.finish(cancel)) pushUndo(dragState.before);
      lastSolve = solveSketch(sketch, { dryRun: true });
      activeConflicts = new Set(lastSolve.conflicts);
      updateStatus();
    }
    if (cancel && dragState?.dragFillet && editorCtx?.kind === 'fillet') {
      editorCtx.radius = dragState.radius;
      edInput.value = fmt(editorCtx.radius);
    }
    target = null;
    pointer = null;
    dragState = null;
    lineStart = null;
    lineCursor = null;
    render();
  }

  function cancelGesture() {
    if (pointer != null) endGesture(true);
  }

  function capture(e) {
    pointer = e.pointerId;
    stage.setPointerCapture(pointer);
  }

  for (const event of ['pointercancel', 'lostpointercapture']) {
    stage.addEventListener(event, e => { if (pointer === e.pointerId) cancelGesture(); });
  }

  stage.addEventListener('pointerdown', e => {
    if (pointer != null || e.button !== 0) return;
    const pt = getPointerPos(e);
    if (tool === 'ink' || tool === 'straighten') {
      if (survey.begin(pt, tool === 'straighten')) {
        dragState = { survey: true };
        capture(e);
      }
      return;
    }
    if (tool === 'move') {
      const hitPt = findNearestPoint(sketch, pt.x, pt.y, 18);
      if (hitPt) {
        const session = beginSketchDrag(sketch, hitPt.id);
        if (!session) return;
        if (editorCtx) closeEditor();
        hideConflict();
        dragState = {
          session,
          before: cloneSketch(sketch),
          status: lastSolve,
          dx: hitPt.x - pt.x,
          dy: hitPt.y - pt.y
        };
        capture(e);
        return;
      }
      if (editorCtx?.kind === 'fillet') {
        const prev = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, editorCtx.radius);
        if (prev && Math.hypot(pt.x - prev.midPoint.x, pt.y - prev.midPoint.y) < 22) {
          dragState = { dragFillet: true, radius: editorCtx.radius };
          capture(e);
          return;
        }
      }
      return;
    }

    if (tool === 'line') {
      const snap = findNearestPoint(sketch, pt.x, pt.y, 16);
      lineStart = snap ? { id: snap.id, x: snap.x, y: snap.y } : { id: null, x: pt.x, y: pt.y };
      lineCursor = { x: pt.x, y: pt.y };
      capture(e);
      render();
      return;
    }

    if (tool === 'dim') {
      const corner = findNearestCorner(pt.x, pt.y, 28);
      if (corner) {
        const existing = sketch.constraints.find(c =>
          c.type === 'angle' &&
          ((c.segA === corner.segA.id && c.segB === corner.segB.id) || (c.segA === corner.segB.id && c.segB === corner.segA.id))
        );
        if (existing) { openConstraintEditor(existing); return; }
        const value = segmentAngle(sketch, corner.segA, corner.segB);
        openConstraintEditor({ type: 'angle', segA: corner.segA.id, segB: corner.segB.id, value, radius: 66 }, true);
        return;
      }
      const seg = findNearestSegment(pt.x, pt.y, 16);
      if (seg) {
        const existing = sketch.constraints.find(c => c.type === 'length' && c.seg === seg.id);
        if (existing) { openConstraintEditor(existing); return; }
        openConstraintEditor({ type: 'length', seg: seg.id, value: segmentLength(sketch, seg), offset: 40 }, true);
      }
      return;
    }

    if (tool === 'fillet') {
      const corner = findNearestCorner(pt.x, pt.y, 28);
      if (editorCtx?.kind === 'fillet' && (!corner || corner.preview.cornerId === editorCtx.cornerId)) {
        const prev = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, editorCtx.radius);
        if (prev && Math.hypot(pt.x - prev.midPoint.x, pt.y - prev.midPoint.y) < 26) {
          dragState = { dragFillet: true, radius: editorCtx.radius };
          capture(e);
          return;
        }
      }
      if (corner) openFilletEditor(corner);
      return;
    }

    if (tool === 'hv') {
      const seg = findNearestSegment(pt.x, pt.y, 16);
      if (!seg) return;
      const a = getPoint(sketch, seg.p1);
      const b = getPoint(sketch, seg.p2);
      const existing = sketch.constraints.find(c => (c.type === 'horizontal' || c.type === 'vertical') && c.seg === seg.id);
      change(draft => {
        if (existing) return removeConstraint(draft, existing.id);
        const kind = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'horizontal' : 'vertical';
        addConstraint(draft, { type: kind, seg: seg.id });
      }, 'Conflitto aggiungendo il vincolo H/V');
      return;
    }

    if (tool === 'perp' || tool === 'parallel') {
      const seg = findNearestSegment(pt.x, pt.y, 16);
      if (!seg) return;
      if (!firstSeg) {
        firstSeg = seg.id;
        setHint('Ora tocca il secondo segmento');
        render();
        return;
      }
      if (firstSeg !== seg.id) {
        const type = tool === 'perp' ? 'perpendicular' : 'parallel';
        change(draft => addConstraint(draft, { type, segA: firstSeg, segB: seg.id }),
          'Relazione incompatibile con i vincoli esistenti');
      }
      firstSeg = null;
      setHint(tool === 'perp' ? 'Tocca due segmenti per renderli perpendicolari' : 'Tocca due segmenti per renderli paralleli');
      render();
      return;
    }

    if (tool === 'pin') {
      const hitPt = findNearestPoint(sketch, pt.x, pt.y, 20);
      if (!hitPt) return;
      const existing = sketch.constraints.find(c => c.type === 'fixed' && c.p === hitPt.id);
      change(draft => {
        if (existing) return removeConstraint(draft, existing.id);
        addConstraint(draft, { type: 'fixed', p: hitPt.id, x: hitPt.x, y: hitPt.y });
      }, 'Impossibile modificare il punto fisso');
    }
  });

  stage.addEventListener('pointermove', e => {
    if (pointer != null && pointer !== e.pointerId) return;
    if (tool === 'ink' || tool === 'straighten') {
      if (!dragState?.survey) return;
      const samples = e.getCoalescedEvents?.();
      const bounds = stage.getBoundingClientRect();
      for (const sample of samples?.length ? samples : [e]) {
        survey.move({ x: sample.clientX - bounds.left, y: sample.clientY - bounds.top });
      }
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; survey.drawLive(); });
      return;
    }
    const pt = getPointerPos(e);
    if (dragState?.dragFillet && editorCtx?.kind === 'fillet') {
      const prev = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, editorCtx.radius);
      if (prev) {
        const d = Math.hypot(pt.x - prev.corner.x, pt.y - prev.corner.y);
        const sinH = Math.sin(prev.angleRad * 0.5);
        const r = d / Math.max(0.25, (1 / sinH) - 1);
        editorCtx.radius = Math.max(4, Math.min(prev.maxRadius, r));
        edInput.value = fmt(editorCtx.radius, 0);
        render();
      }
      return;
    }
    if (dragState?.session) {
      target = { x: pt.x + dragState.dx, y: pt.y + dragState.dy };
      if (!frame) frame = requestAnimationFrame(moveVertex);
      return;
    }
    if (tool === 'line' && lineStart) {
      const snap = findNearestPoint(sketch, pt.x, pt.y, 14, lineStart.id);
      lineCursor = snap ? { x: snap.x, y: snap.y, snapId: snap.id } : { x: pt.x, y: pt.y, snapId: null };
      render();
      return;
    }
    const nextPt = findNearestPoint(sketch, pt.x, pt.y, 16)?.id || null;
    const nextCorner = (tool === 'fillet' || tool === 'dim') ? (findNearestCorner(pt.x, pt.y, 28)?.point.id || null) : null;
    const nextSeg = nextPt || nextCorner ? null : (findNearestSegment(pt.x, pt.y, 14)?.id || null);
    if (nextPt !== hover.pointId || nextSeg !== hover.segId || nextCorner !== hover.cornerId) {
      hover = { pointId: nextPt, segId: nextSeg, cornerId: nextCorner };
      render();
    }
  });

  stage.addEventListener('pointerup', e => {
    if (pointer !== e.pointerId) return;
    const pt = getPointerPos(e);
    if (dragState?.survey) survey.move(pt);
    if (dragState?.session) {
      target = { x: pt.x + dragState.dx, y: pt.y + dragState.dy };
    }
    if (tool === 'line' && lineStart) {
      const snap = findNearestPoint(sketch, pt.x, pt.y, 14, lineStart.id);
      const end = snap || pt;
      if (Math.hypot(end.x - lineStart.x, end.y - lineStart.y) >= 16) {
        change(draft => {
          const p1 = lineStart.id ? getPoint(draft, lineStart.id) : addPoint(draft, lineStart.x, lineStart.y);
          const p2 = snap ? getPoint(draft, snap.id) : addPoint(draft, pt.x, pt.y);
          const seg = addSegment(draft, p1.id, p2.id);
          const ortho = inferOrthogonalConstraint(p1, p2, 6);
          if (ortho) addConstraint(draft, { type: ortho, seg: seg.id });
        }, 'Il nuovo segmento è incompatibile con lo schizzo');
      }
    }
    endGesture(false);
  });

  function render() {
    if (!sketch) return;
    const moving = dragState?.session?.component;
    if (!moving) {
      stage.replaceChildren();
      drawSketch(sketch, stage);
      survey.draw();
      return;
    }
    if (!dragState.layer) {
      const rest = {};
      for (const key of ['points', 'segments', 'arcs', 'constraints']) {
        const selected = new Set(moving[key]);
        rest[key] = sketch[key].filter(item => !selected.has(item));
      }
      stage.replaceChildren();
      survey.draw();
      drawSketch(rest, stage);
      dragState.layer = svgEl('g', { 'pointer-events': 'none' }, stage);
    }
    dragState.layer.replaceChildren();
    drawSketch(moving, dragState.layer);
  }

  function drawSketch(current, container) {
    const gDims = svgEl('g', {}, container);
    const gGeom = svgEl('g', {}, container);
    const gBadges = svgEl('g', {}, container);
    const gPts = svgEl('g', {}, container);
    const gPreview = svgEl('g', {}, container);

    for (const seg of current.segments) {
      const a = getPoint(current, seg.p1);
      const b = getPoint(current, seg.p2);
      if (!a || !b) continue;
      const isFirst = firstSeg === seg.id;
      const isHover = hover.segId === seg.id;
      svgEl('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: isFirst ? '#0284c7' : (isHover ? '#0ea5e9' : '#1e293b'),
        'stroke-width': isFirst || isHover ? 3 : 2.2,
        'stroke-linecap': 'round'
      }, gGeom);
    }

    for (const arc of current.arcs) {
      const c = getPoint(current, arc.cx);
      const p1 = getPoint(current, arc.p1);
      const p2 = getPoint(current, arc.p2);
      if (!c || !p1 || !p2) continue;
      const d = `M ${p1.x} ${p1.y} A ${arc.r} ${arc.r} 0 0 ${arc.ccw ? 1 : 0} ${p2.x} ${p2.y}`;
      svgEl('path', {
        d, fill: 'none', stroke: '#1e293b', 'stroke-width': 2.2, 'stroke-linecap': 'round'
      }, gGeom);
      const radC = current.constraints.find(x => x.type === 'radius' && x.arc === arc.id);
      if (radC) {
        const mx = (p1.x + p2.x) * 0.5;
        const my = (p1.y + p2.y) * 0.5;
        const dx = mx - c.x;
        const dy = my - c.y;
        const dl = Math.hypot(dx, dy) || 1;
        const ax = c.x + dx / dl * arc.r;
        const ay = c.y + dy / dl * arc.r;
        const lx = c.x + dx / dl * (arc.r + 34);
        const ly = c.y + dy / dl * (arc.r + 34);
        const isBad = activeConflicts.has(radC.id);
        const col = isBad ? '#e11d48' : '#0284c7';
        const grp = svgEl('g', { style: 'cursor:pointer' }, gDims);
        svgEl('line', { x1: c.x, y1: c.y, x2: ax, y2: ay, stroke: col, 'stroke-width': 1.1, 'stroke-dasharray': '3 3' }, grp);
        svgEl('line', { x1: ax, y1: ay, x2: lx, y2: ly, stroke: col, 'stroke-width': 1.2 }, grp);
        svgEl('rect', {
          x: lx - 22, y: ly - 10, width: 44, height: 20, rx: 6,
          fill: isBad ? '#ffe4e6' : '#ffffff', stroke: col, 'stroke-width': 1.1
        }, grp);
        const txt = svgEl('text', {
          x: lx, y: ly + 4, 'text-anchor': 'middle', 'font-size': 11,
          'font-weight': 650, fill: isBad ? '#be123c' : '#075985'
        }, grp);
        txt.textContent = `R ${fmt(arc.r, 0)}`;
        grp.addEventListener('pointerdown', e => { e.stopPropagation(); openConstraintEditor(radC); });
      }
    }

    for (const c of current.constraints) {
      const isBad = activeConflicts.has(c.id);
      const col = isBad ? '#e11d48' : '#0284c7';
      if (c.type === 'length') {
        const seg = getSegment(current, c.seg);
        if (!seg) continue;
        const a = getPoint(current, seg.p1);
        const b = getPoint(current, seg.p2);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) continue;
        const nx = -dy / len;
        const ny = dx / len;
        const off = c.offset || 40;
        const x1 = a.x + nx * off;
        const y1 = a.y + ny * off;
        const x2 = b.x + nx * off;
        const y2 = b.y + ny * off;
        const grp = svgEl('g', { style: 'cursor:pointer' }, gDims);
        svgEl('line', { x1: a.x, y1: a.y, x2: x1 + nx * 5 * Math.sign(off), y2: y1 + ny * 5 * Math.sign(off), stroke: col, 'stroke-opacity': 0.45, 'stroke-width': 1 }, grp);
        svgEl('line', { x1: b.x, y1: b.y, x2: x2 + nx * 5 * Math.sign(off), y2: y2 + ny * 5 * Math.sign(off), stroke: col, 'stroke-opacity': 0.45, 'stroke-width': 1 }, grp);
        svgEl('line', { x1, y1, x2, y2, stroke: col, 'stroke-width': 1.25 }, grp);
        const mx = (x1 + x2) * 0.5;
        const my = (y1 + y2) * 0.5;
        const lbl = `${fmt(c.value, 2)} mm`;
        const w = Math.max(50, lbl.length * 7.2 + 12);
        svgEl('rect', {
          x: mx - w / 2, y: my - 10, width: w, height: 20, rx: 6,
          fill: isBad ? '#e11d48' : '#ffffff', stroke: col, 'stroke-width': 1.15
        }, grp);
        const t = svgEl('text', {
          x: mx, y: my + 4, 'text-anchor': 'middle', 'font-size': 11,
          'font-weight': 650, fill: isBad ? '#ffffff' : '#075985'
        }, grp);
        t.textContent = lbl;
        grp.addEventListener('pointerdown', e => { e.stopPropagation(); openConstraintEditor(c); });
      } else if (c.type === 'angle') {
        const sA = getSegment(current, c.segA);
        const sB = getSegment(current, c.segB);
        if (!sA || !sB) continue;
        let vId = null, oA = null, oB = null;
        if (sA.p1 === sB.p1) { vId = sA.p1; oA = sA.p2; oB = sB.p2; }
        else if (sA.p1 === sB.p2) { vId = sA.p1; oA = sA.p2; oB = sB.p1; }
        else if (sA.p2 === sB.p1) { vId = sA.p2; oA = sA.p1; oB = sB.p2; }
        else if (sA.p2 === sB.p2) { vId = sA.p2; oA = sA.p1; oB = sB.p1; }
        if (!vId) continue;
        const V = getPoint(current, vId);
        const A = getPoint(current, oA);
        const B = getPoint(current, oB);
        const a1 = Math.atan2(A.y - V.y, A.x - V.x);
        const a2 = Math.atan2(B.y - V.y, B.x - V.x);
        let sw = a2 - a1;
        while (sw <= -Math.PI) sw += 2 * Math.PI;
        while (sw > Math.PI) sw -= 2 * Math.PI;
        const r = c.radius || 68;
        const sx = V.x + Math.cos(a1) * r;
        const sy = V.y + Math.sin(a1) * r;
        const ex = V.x + Math.cos(a2) * r;
        const ey = V.y + Math.sin(a2) * r;
        const grp = svgEl('g', { style: 'cursor:pointer' }, gDims);
        svgEl('path', {
          d: `M ${sx} ${sy} A ${r} ${r} 0 0 ${sw >= 0 ? 1 : 0} ${ex} ${ey}`,
          fill: 'none', stroke: col, 'stroke-width': 1.3
        }, grp);
        const midA = a1 + sw * 0.5;
        const lx = V.x + Math.cos(midA) * (r + 18);
        const ly = V.y + Math.sin(midA) * (r + 18);
        const angleLabel = fmt(fromRadians(Math.abs(sw), angleUnit), 2) + angleSuffix(angleUnit);
        const width = Math.max(42, angleLabel.length * 7 + 12);
        svgEl('rect', {
          x: lx - width / 2, y: ly - 10, width, height: 20, rx: 6,
          fill: isBad ? '#e11d48' : '#ffffff', stroke: col, 'stroke-width': 1.15
        }, grp);
        const t = svgEl('text', {
          x: lx, y: ly + 4, 'text-anchor': 'middle', 'font-size': 11,
          'font-weight': 650, fill: isBad ? '#ffffff' : '#075985'
        }, grp);
        t.textContent = angleLabel;
        grp.addEventListener('pointerdown', e => { e.stopPropagation(); openConstraintEditor(c); });
      } else if (c.type === 'horizontal' || c.type === 'vertical') {
        const seg = getSegment(current, c.seg);
        if (!seg) continue;
        const a = getPoint(current, seg.p1);
        const b = getPoint(current, seg.p2);
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const bx = c.type === 'horizontal' ? mx : mx - 18;
        const by = c.type === 'horizontal' ? my + 16 : my;
        const grp = svgEl('g', { style: 'cursor:pointer' }, gBadges);
        svgEl('rect', {
          x: bx - 10, y: by - 10, width: 20, height: 20, rx: 6,
          fill: isBad ? '#ffe4e6' : '#e0f2fe', stroke: isBad ? '#e11d48' : '#7dd3fc', 'stroke-width': 1
        }, grp);
        const t = svgEl('text', {
          x: bx, y: by + 4, 'text-anchor': 'middle', 'font-size': 10.5,
          'font-weight': 700, fill: isBad ? '#be123c' : '#0369a1'
        }, grp);
        t.textContent = c.type === 'horizontal' ? 'H' : 'V';
        grp.addEventListener('pointerdown', e => {
          e.stopPropagation();
          if (pointer == null) change(draft => removeConstraint(draft, c.id), 'Impossibile rimuovere il vincolo');
        });
      } else if (c.type === 'perpendicular' || c.type === 'parallel') {
        const sA = getSegment(current, c.segA);
        const sB = getSegment(current, c.segB);
        if (!sA || !sB) continue;
        const b1 = getPoint(current, sB.p1);
        const b2 = getPoint(current, sB.p2);
        const mx = (b1.x + b2.x) * 0.5;
        const my = (b1.y + b2.y) * 0.5;
        const grp = svgEl('g', { style: 'cursor:pointer' }, gBadges);
        svgEl('rect', {
          x: mx - 10, y: my - 26, width: 20, height: 20, rx: 6,
          fill: isBad ? '#ffe4e6' : '#e0f2fe', stroke: isBad ? '#e11d48' : '#7dd3fc', 'stroke-width': 1
        }, grp);
        const t = svgEl('text', {
          x: mx, y: my - 12, 'text-anchor': 'middle', 'font-size': 12,
          'font-weight': 700, fill: isBad ? '#be123c' : '#0369a1'
        }, grp);
        t.textContent = c.type === 'perpendicular' ? '⊥' : '∥';
        grp.addEventListener('pointerdown', e => {
          e.stopPropagation();
          if (pointer == null) change(draft => removeConstraint(draft, c.id), 'Impossibile rimuovere il vincolo');
        });
      } else if (c.type === 'pointOnLine') {
        const seg = getSegment(current, c.seg);
        const vp = getPoint(current, c.p);
        if (!seg || !vp || !vp.virtual) continue;
        const a = getPoint(current, seg.p1);
        const b = getPoint(current, seg.p2);
        if (!a || !b) continue;
        const near = Math.hypot(a.x - vp.x, a.y - vp.y) <= Math.hypot(b.x - vp.x, b.y - vp.y) ? a : b;
        svgEl('line', {
          x1: near.x, y1: near.y, x2: vp.x, y2: vp.y,
          stroke: '#94a3b8', 'stroke-width': 1.25, 'stroke-dasharray': '4 3',
          'pointer-events': 'none'
        }, gPreview);
      }
    }

    if (tool === 'line' && lineStart && lineCursor) {
      svgEl('line', {
        x1: lineStart.x, y1: lineStart.y, x2: lineCursor.x, y2: lineCursor.y,
        stroke: '#0284c7', 'stroke-width': 2.2, 'stroke-dasharray': '6 5'
      }, gPreview);
      const ortho = inferOrthogonalConstraint(lineStart, lineCursor, 6);
      if (ortho) {
        const mx = (lineStart.x + lineCursor.x) * 0.5;
        const my = (lineStart.y + lineCursor.y) * 0.5 - 16;
        svgEl('rect', { x: mx - 11, y: my - 10, width: 22, height: 20, rx: 6, fill: '#0284c7' }, gPreview);
        const t = svgEl('text', { x: mx, y: my + 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: '#fff' }, gPreview);
        t.textContent = ortho === 'horizontal' ? 'H' : 'V';
      }
    }

    if (editorCtx?.kind === 'fillet') {
      const f = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, editorCtx.radius);
      if (f) {
        svgEl('path', {
          d: `M ${f.tA.x} ${f.tA.y} L ${f.corner.x} ${f.corner.y} L ${f.tB.x} ${f.tB.y}`,
          fill: 'none', stroke: '#94a3b8', 'stroke-width': 1.5, 'stroke-dasharray': '5 4'
        }, gPreview);
        svgEl('path', {
          d: `M ${f.tA.x} ${f.tA.y} A ${f.radius} ${f.radius} 0 0 ${f.ccw ? 1 : 0} ${f.tB.x} ${f.tB.y}`,
          fill: 'none', stroke: '#0ea5e9', 'stroke-width': 3.5, 'stroke-linecap': 'round'
        }, gPreview);
        svgEl('line', {
          x1: f.center.x, y1: f.center.y, x2: f.midPoint.x, y2: f.midPoint.y,
          stroke: '#0284c7', 'stroke-width': 1.3
        }, gPreview);
        svgEl('circle', {
          cx: f.midPoint.x, cy: f.midPoint.y, r: 9,
          fill: 'rgba(14,165,233,0.28)', stroke: '#0284c7', 'stroke-width': 2
        }, gPreview);
      }
    }

    for (const p of current.points) {
      const isArcCenter = current.arcs.some(a => a.cx === p.id);
      const isFixed = current.constraints.some(c => c.type === 'fixed' && c.p === p.id);
      const isHov = hover.pointId === p.id || hover.cornerId === p.id;
      if (isArcCenter) {
        svgEl('circle', { cx: p.x, cy: p.y, r: 3, fill: '#94a3b8' }, gPts);
        continue;
      }
      if (p.virtual) {
        svgEl('circle', {
          cx: p.x, cy: p.y, r: isHov ? 7.5 : 5.2,
          fill: isFixed ? '#0284c7' : '#ffffff',
          stroke: isFixed ? '#075985' : '#64748b',
          'stroke-width': isHov ? 2.4 : 1.7,
          'stroke-dasharray': isFixed ? 'none' : '2.5 2',
          style: 'cursor:pointer'
        }, gPts);
        continue;
      }
      svgEl('circle', {
        cx: p.x, cy: p.y, r: isHov ? 8.5 : 6.2,
        fill: isFixed ? '#0284c7' : '#ffffff',
        stroke: isFixed ? '#075985' : (isHov ? '#0ea5e9' : '#0284c7'),
        'stroke-width': isHov ? 2.8 : 2,
        style: tool === 'move' ? 'cursor:grab' : 'cursor:pointer'
      }, gPts);
    }
  }

  const handleResize = () => render();
  const handleKeydown = e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.stopPropagation();
      undo();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      if (pointer != null) {
        cancelGesture();
      } else if (tool === 'straighten') {
        setTool('ink');
      } else if (editorCtx || firstSeg || lineStart) {
        hideConflict();
        closeEditor();
        firstSeg = null;
        lineStart = null;
        render();
      } else if (onClose) {
        destroy();
        onClose();
      }
    }
  };

  function destroy() {
    cancelGesture();
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('keydown', handleKeydown, true);
    root.remove();
  }

  root.querySelectorAll('[data-preset]').forEach(btn => {
    btn.onclick = () => loadPreset(btn.dataset.preset);
  });
  root.querySelectorAll('[data-tool]').forEach(btn => {
    btn.onclick = () => setTool(btn.dataset.tool);
  });
  undoBtn.onclick = undo;
  closeOverlayBtn?.addEventListener('click', () => {
    destroy();
    onClose?.();
  });
  window.addEventListener('resize', handleResize);
  window.addEventListener('keydown', handleKeydown, true);

  loadPreset('bracket');
  return { destroy, loadPreset, setTool };
}

export function openParametricDemoOverlay(angleUnit = 'deg', onAngleUnit = null) {
  if (activeOverlay) return activeOverlay;
  activeOverlay = mountParametricDemo(document.body, {
    showCloseButton: true, angleUnit, onAngleUnit,
    onClose: () => {
      activeOverlay = null;
    }
  });
  return activeOverlay;
}

export function closeParametricDemoOverlay() {
  if (!activeOverlay) return;
  const instance = activeOverlay;
  activeOverlay = null;
  instance.destroy();
}
