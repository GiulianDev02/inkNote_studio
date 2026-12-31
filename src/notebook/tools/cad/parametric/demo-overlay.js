import './demo-overlay.css';
import { resolveRecognitionPhysScale } from '../../shapes/recognition-scale.js';
import { computeDimensionLineGeometry } from '../cad-dimensioning.js';
import { normalizeCadUnit } from '../cad-scale.js';
import { createMeasurementInk } from './measurement-ink.js';
import { canCalibrate, displayLength, modelLength, measurementScene, setMeasuredLength, wallWritingScene } from './measurements.js';
import { angleSuffix, fromRadians, toRadians } from '../cad-angle.js';
import { bendWall, circularWall, convertWall, measureWall, signedHeight,
  toggleTangent, wallDistance, wallGeometry, wallPath } from './wall-arc.js';
import { createNetworkPanel, networkMarkup } from './network-panel.js';
import { diagonalWritingScene, networkReadings, rescaleControls, setDiagonal } from './network.js';
import { createRefinement, refineMarkup, refineTuning } from './refine-panel.js';
import { createTuningPanel, tuningMarkup } from './tuning-panel.js';
import { distance, refineTrial, snapTarget, touchesMeasures } from './refine.js';
import { appendProposal, createSurvey, surveyMarkup, surveyTuning } from './survey.js';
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
  ${refineMarkup}
  ${tuningMarkup(surveyTuning + refineTuning)}
  ${networkMarkup}
  <div class="cp-hud-top">
    <div class="cp-hud-pill">
      <div class="cp-brand"><span class="cp-brand-dot"></span>Solver Parametrico <span class="cp-brand-tag">bozza</span></div>
      <span class="cp-tb-sep cp-tb-sep--sm"></span>
      <button type="button" class="cp-seg-btn active" data-preset="bracket">Staffa a L</button>
      <button type="button" class="cp-seg-btn" data-preset="angle">Angolo</button>
      <button type="button" class="cp-seg-btn" data-preset="survey">Rilievo</button>
      <button type="button" class="cp-seg-btn" data-preset="empty">Vuoto</button>
    </div>

    <div class="cp-hud-right">
      <select class="cp-angle-unit" data-role="lengthUnit" aria-label="Unità di lunghezza">
        <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option>
      </select>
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
    <div data-role="wallOptions" class="cp-wall-options" hidden>
      <div class="cp-wall-tabs">
        <button type="button" data-metric="chord">Corda</button>
        <button type="button" data-metric="sagitta">Freccia</button>
        <button type="button" data-metric="radius">Raggio</button>
      </div>
      <div data-role="wallInfo"></div>
    </div>
    <select class="cp-diag-select" data-role="diagMode" aria-label="Uso diagonale" hidden>
      <option value="1">Da compensare · peso 1</option>
      <option value="4">Da compensare · peso 4</option>
      <option value="0.25">Da compensare · peso 0,25</option>
      <option value="-1">Solo controllo · non sposta i vertici</option>
      <option value="0">Fissa · applica subito</option>
    </select>
    <div class="cp-ed-main">
      <label class="cp-ed-input-wrap">
        <input type="text" data-role="edInput" inputmode="none" aria-label="Valore">
        <span class="cp-ed-unit" data-role="edUnit">mm</span>
      </label>
      <button type="submit" class="cp-ed-apply">Applica</button>
    </div>
    <div class="cp-length-options" data-role="lengthOptions" hidden>
      <label data-role="scaleRow"><input type="checkbox" data-role="calibrate"> Prima misura: imposta la scala senza deformare</label>
      <div data-role="anchorRow">
        <span>Tieni fermo</span>
        <button type="button" class="cp-ed-chip" data-anchor="auto">Auto</button>
        <button type="button" class="cp-ed-chip" data-anchor="p1">A</button>
        <button type="button" class="cp-ed-chip" data-anchor="p2">B</button>
      </div>
    </div>
    <div data-role="reading" class="cp-reading" role="status" hidden></div>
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
      <span title="Raddrizza le linee e riconosci gli archi">Ricostruisci</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="refine">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 6h12m3 3v12M3 15h6v6"/><circle cx="18" cy="6" r="3"/><path d="m10 13 4-4" stroke-dasharray="2 2"/></svg>
      <span>Rifinisci</span>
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
    <button type="button" class="cp-tool-btn" data-tool="diagonal">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 17V5h18v12H3Z" opacity=".55"/><path d="M4 17L20 5" stroke-dasharray="3 2"/><circle cx="4" cy="17" r="2"/><circle cx="20" cy="5" r="2"/></svg>
      <span>Diagonale</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="verify">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 18h18M5 15V8m5 7V3m5 12v-4m-1-5 3 3 5-6"/></svg>
      <span>Verifica</span>
    </button>
    <button type="button" class="cp-tool-btn" data-role="visibility" aria-pressed="true" hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12Q12-3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
      <span>Nascondi D</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="curve">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 17a9 9 0 0 1 18 0"/><path d="M3 17h18" stroke-dasharray="3 3"/><circle cx="12" cy="8" r="2"/></svg>
      <span>Curva</span>
    </button>
    <button type="button" class="cp-tool-btn" data-tool="tangent">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 5h20M12 5a9 9 0 0 1 9 9v6"/><circle cx="12" cy="5" r="2"/></svg>
      <span>Tangente</span>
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

function mountParametricDemo(parent, { onClose = null, showCloseButton = Boolean(onClose), angleUnit = 'deg', onAngleUnit = null, lengthUnit = 'mm', onLengthUnit = null, profile = null, platform = null } = {}) {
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
  let mmPerUnit = 1;
  let fromSurvey = false;
  let scene = null;
  const dimHint = 'Scrivi la misura sul lato · Tocca una retta, un arco o uno spigolo per quotarlo';
  let lastSolve = { status: 'ok', dof: 0, conflicts: [], elapsedMs: 0 };
  let history = [];
  let tool = 'move';
  let dragState = null;
  let lineStart = null;
  let lineCursor = null;
  let firstSeg = null;
  let diagonalStart = null, showDiagonals = true;
  const diagonalHint = 'Tocca due vertici per registrare una distanza · Verifica per compensare';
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
  const parseNum = s => /^\d+(?:[.,]\d+)?$/.test(s.trim()) ? Number(s.trim().replace(',', '.')) : NaN;

  const lengthText = value => String(Number(displayLength(value, lengthUnit, mmPerUnit).toFixed(6))).replace('.', ',');
  const toModel = value => modelLength(value, lengthUnit, mmPerUnit);
  const writing = createMeasurementInk({
    stage, svgEl, profile, getScene: () => scene,
    tap: (pt, label) => {
      if (tool === 'diagonal') closeEditor();
      else tapDimension(pt, label);
    },
    physScale: resolveRecognitionPhysScale({ platform, physicalDensityRatio: platform?.physicalDensityRatio }),
    suggest: (seg, result) => {
      if (seg.diagonal) {
        editorCard.classList.add('show');
        showReading(result);
        render();
      } else if (seg.arc) {
        openWall(seg.arc, seg.metric, true);
        showReading(result);
      } else openLength(seg, { result });
    }, hint: setHint
  });

  const survey = createSurvey({
    q, svgEl, stage, getAngleUnit: () => angleUnit, render,
    exit: () => setTool('ink'),
    apply(proposal, remainder) {
      if (!change(draft => appendProposal(draft, proposal), 'Conversione non riuscita. Schizzo invariato.')) return;
      survey.ink = remainder;
      fromSurvey = true;
      setTool('dim');
    }
  });

  const tuning = createTuningPanel(root, q);
  const refinement = createRefinement({
    closeTuning: tuning.close,
    q, svgEl, stage, getSketch: () => sketch, render, undo, angleUnit: () => angleUnit,
    exit(message) { setTool('move'); if (message) setHint(message); },
    commit: draft => change(copy => Object.assign(copy, draft), 'Rifinitura non compatibile con le quote')
  });

  q('existingGeometry').onclick = () => { setTool('refine'); refinement.preview(false); };

  // Lo spostamento ha già una sola voce di cronologia. Confermando lo snap
  // si completa quella stessa operazione, senza aggiungere un secondo Annulla.
  let pendingSnap = null;
  function dismissSnap() {
    pendingSnap = null;
    q('snapMenu').hidden = true;
  }
  q('snapMove').onclick = () => { dismissSnap(); render(); };
  q('snapJoin').onclick = () => {
    if (!pendingSnap?.draft) return;
    sketch = pendingSnap.draft;
    dismissSnap();
    lastSolve = solveSketch(sketch, { dryRun: true });
    updateStatus();
    setHint('Collegamento creato · Annulla ripristina anche lo spostamento');
    render();
  };

  const network = createNetworkPanel({
    q, getSketch: () => sketch, unit: () => lengthUnit, scale: () => mmPerUnit,
    render, exit: () => setTool('move'),
    apply(draft) {
      if (change(copy => Object.assign(copy, draft), 'Compensazione non applicata')) {
        setTool('move');
        setHint('Compensazione applicata · Verifica per confrontare le misure rilevate');
      }
    }
  });
  q('visibility').onclick = () => { showDiagonals = !showDiagonals; render(); };

  q('lengthUnit').value = lengthUnit;
  q('lengthUnit').onchange = e => {
    const next = normalizeCadUnit(e.target.value);
    cancelGesture();
    if (editorCtx?.kind === 'wall' || editorCtx?.kind === 'diagonal' || editorCtx?.type === 'length') {
      const current = edInput.value === editorCtx.display ? editorCtx.original : toModel(parseNum(edInput.value));
      lengthUnit = next;
      edUnit.textContent = next;
      editorCtx.display = lengthText(editorCtx.original);
      edInput.value = Number.isFinite(current) && current > 0 ? lengthText(current) : '';
      q('reading').hidden = true;
      if (editorCtx.kind === 'wall') updateWallInfo();
      writing.clear();
    } else {
      if (writing.active || (editorCtx && editorCtx.type !== 'angle')) {
        hideConflict();
        closeEditor();
      }
      lengthUnit = next;
    }
    if (editorCtx?.kind === 'diagonal') updateDiagonalInfo();
    network.refresh();
    onLengthUnit?.(next);
    render();
  };

  q('angleUnit').value = angleUnit;
  q('angleUnit').onchange = e => {
    const previousUnit = angleUnit;
    angleUnit = e.target.value;
    onAngleUnit?.(angleUnit);
    survey.updateControls();
    refinement.sync();
    if (editorCtx?.kind === 'wall') updateWallInfo();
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
    history.push({ sketch: previous, ink: survey.ink, mmPerUnit, fromSurvey });
    if (history.length > 40) history.shift();
    undoBtn.disabled = history.length === 0;
  }

  function change(edit, message, retry = null, dimension = false) {
    dismissSnap();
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
    dismissSnap();
    if (tool === 'refine') {
      const wasPreview = refinement.previewing;
      refinement.reset();
      if (wasPreview || !history.length) { render(); return; }
    }
    if (tool === 'verify') { setTool('move'); return; }
    diagonalStart = null;
    if (writing.active) { hideConflict(); closeEditor(); return; }
    if (tool === 'straighten') { setTool('ink'); return; }
    if (!history.length) return;
    const previous = history.pop();
    sketch = previous.sketch;
    mmPerUnit = previous.mmPerUnit;
    fromSurvey = previous.fromSurvey;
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
    dismissSnap();
    if (tool === 'verify' || tool === 'diagonal' || tool === 'refine') setTool('move');
    diagonalStart = null;
    showDiagonals = true;
    history = [];
    mmPerUnit = 1;
    fromSurvey = false;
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
    else if (name === 'survey') {
      sketch = createSketch();
      const width = Math.max(100, Math.min(380, vw * 0.39, (vh - 260) / 0.75));
      const x = Math.max(44, vw * 0.25 - width / 2), y = Math.max(112, (vh - width * 0.75) / 2 - 20);
      const points = [[0, 0], [1, 0], [1, 0.75], [0, 0.75]]
        .map(([u, v]) => addPoint(sketch, x + width * u, y + width * v).id);
      points.forEach((p, i) => {
        const seg = addSegment(sketch, p, points[(i + 1) % 4]);
        addConstraint(sketch, { type: 'length', seg: seg.id, value: segmentLength(sketch, seg) });
      });
      mmPerUnit = 4000 / width;
      setDiagonal(sketch, { p1: points[0], p2: points[2] }, 5000 / mmPerUnit, 1);
      setDiagonal(sketch, { p1: points[1], p2: points[3] }, 5030 / mmPerUnit, 1);
      setTool('verify');
    } else sketch = createSketch();
    lastSolve = solveSketch(sketch, { softAnchor: true });
    activeConflicts = new Set(lastSolve.conflicts);
    root.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('active', b.dataset.preset === name));
    updateStatus();
    render();
  }

  function setTool(next) {
    cancelGesture();
    dismissSnap();
    const repeat = next === 'straighten' && !survey.ink.length && (sketch.segments.length || sketch.arcs.length);
    if (repeat) next = 'refine';
    hideConflict();
    if (editorCtx || writing.active) closeEditor();
    tool = next;
    diagonalStart = null;
    if (next === 'diagonal') showDiagonals = true;
    network.activate(next === 'verify');
    refinement.activate(next === 'refine');
    root.classList.toggle('cp-in-refine', next === 'refine');
    root.classList.toggle('cp-checking', next === 'verify');
    root.classList.toggle('cp-diagonal', next === 'diagonal');
    hover = { pointId: null, segId: null, cornerId: null };
    root.classList.toggle('cp-in-survey', next === 'ink' || next === 'straighten');
    root.classList.toggle('cp-in-preview', next === 'straighten');
    q('existingGeometry').hidden = !sketch.segments.length && !sketch.arcs.length;
    survey.activate(next === 'straighten');
    lineStart = null;
    lineCursor = null;
    firstSeg = null;
    root.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === next));
    stage.style.cursor = ['line', 'ink', 'straighten'].includes(next) ? 'crosshair' : 'default';
    const hints = {
      ink: 'Disegna a mano libera, poi scegli Ricostruisci',
      straighten: 'Tocca una parete per escluderla o reinserirla · Arancione: incerta',
      move: 'Trascina un vertice o la maniglia C di un arco',
      line: 'Tocca e trascina per aggiungere segmenti (snap + H/V automatici)',
      dim: dimHint,
      diagonal: diagonalHint,
      verify: 'Confronta misure rilevate e calcolate',
      curve: 'Tocca una retta per curvarla o un arco per raddrizzarlo',
      tangent: 'Tocca un arco, poi la retta adiacente per aggiungere o togliere la tangenza',
      fillet: 'Tocca uno spigolo condiviso per creare un raccordo tangente',
      hv: 'Tocca un segmento per aggiungere o togliere il vincolo Orizzontale / Verticale',
      perp: 'Tocca due segmenti per renderli perpendicolari',
      parallel: 'Tocca due segmenti per renderli paralleli',
      pin: 'Tocca un punto per fissarlo o sbloccarlo sul foglio'
    };
    setHint(hints[next] || '');
    if (repeat) refinement.preview(false);
    else render();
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

  function nearestWall(pt, handles = false) {
    let best = null, distance = 17;
    for (const arc of sketch.arcs) {
      if (arc.isFillet) continue;
      const g = wallGeometry(sketch, arc);
      const d = handles ? Math.hypot(pt.x - g.handle.x, pt.y - g.handle.y) : wallDistance(g, pt);
      if (d < distance) { best = arc; distance = d; }
    }
    return best;
  }

  function setSurveyScale(scale) {
    rescaleControls(sketch, mmPerUnit, scale);
    mmPerUnit = scale;
    render();
  }

  function updateDiagonalInfo() {
    const { diagonal } = editorCtx;
    const weight = Number(q('diagMode').value);
    q('calibrate').disabled = weight === -1;
    if (weight === -1) q('calibrate').checked = false;
    edSub.textContent = 'Calcolata: ' + lengthText(segmentLength(sketch, diagonal)) + ' ' + lengthUnit;
    editorCard.querySelector('[type="submit"]').textContent = weight === 0 ? 'Applica' : 'Registra';
    setHint('Scrivi la distanza al centro della diagonale o usa il tastierino');
  }

  q('diagMode').onchange = updateDiagonalInfo;

  function openDiagonal(diagonal) {
    hideConflict();
    closeEditor();
    diagonalStart = null;
    const a = getPoint(sketch, diagonal.p1), b = getPoint(sketch, diagonal.p2);
    const original = diagonal.observed ?? diagonal.value ?? segmentLength(sketch, diagonal);
    const name = networkReadings(sketch).find(row => row.id === diagonal.id)?.name;
    editorCtx = { kind: 'diagonal', diagonal, original, display: lengthText(original), replace: true };
    edTitle.textContent = name ? 'Diagonale ' + name : 'Diagonale';
    edInput.value = editorCtx.display;
    edUnit.textContent = lengthUnit;
    edPresets.replaceChildren();
    q('reading').hidden = q('anchorRow').hidden = true;
    q('lengthOptions').hidden = q('scaleRow').hidden = !canCalibrate(sketch);
    q('calibrate').checked = canCalibrate(sketch) && (fromSurvey || lengthUnit !== 'mm');
    q('diagMode').hidden = false;
    q('diagMode').value = String(diagonal.weight ?? 0);
    if (diagonal.id) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'cp-ed-chip danger';
      del.textContent = 'Rimuovi diagonale';
      del.onclick = () => change(draft => removeConstraint(draft, diagonal.id), 'Impossibile rimuovere la diagonale');
      edPresets.append(del);
    }
    updateDiagonalInfo();
    editorCard.classList.toggle('cp-left', a.x + b.x > stage.clientWidth);
    editorCard.classList.add('show');
    render();
  }

  function submitDiagonal(num) {
    const { diagonal, original, display } = editorCtx;
    const next = edInput.value === display ? original : toModel(num);
    const weight = Number(q('diagMode').value);
    const calibrate = weight !== -1 && canCalibrate(sketch) && q('calibrate').checked;
    const distance = segmentLength(sketch, diagonal);
    const scale = calibrate ? mmPerUnit * next / distance : mmPerUnit;
    if (!(scale > 0 && Number.isFinite(scale))) return;
    if (diagonal.observed === next && weight === diagonal.weight) { closeEditor(); return; }
    if (change(draft => setDiagonal(draft, diagonal, calibrate ? distance : next, weight),
      'Distanza incompatibile. Prova «Da compensare» o «Solo controllo».')) {
      setSurveyScale(scale);
      setHint(weight > 0 ? 'Registrata · Aggiungi un’altra diagonale o apri Verifica → Anteprima'
        : weight < 0 ? 'Controllo registrato · Vedi lo scarto in Verifica' : 'Diagonale fissata');
    }
  }

  function tapDimension(pt, label) {
    hideConflict();
    closeEditor();
    if (label) { openLength(getSegment(sketch, label)); return; }
    const arc = nearestWall(pt);
    if (arc) { openWall(arc); return; }
    const corner = findNearestCorner(pt.x, pt.y, 22);
    const seg = findNearestSegment(pt.x, pt.y, 16);
    if (seg && (!corner || segmentLength(sketch, seg) < 44 &&
        Math.hypot(pt.x - corner.point.x, pt.y - corner.point.y) > 8)) {
      openLength(seg);
    } else if (corner) {
      const { segA, segB } = corner;
      const existing = sketch.constraints.find(c => c.type === 'angle' &&
        ((c.segA === segA.id && c.segB === segB.id) || (c.segA === segB.id && c.segB === segA.id)));
      openConstraintEditor(existing || { type: 'angle', segA: segA.id, segB: segB.id,
        value: segmentAngle(sketch, segA, segB), radius: 66 }, !existing);
    }
  }

  function updateWallInfo() {
    const { arc, type } = editorCtx;
    const g = wallGeometry(sketch, arc);
    const locks = sketch.constraints.filter(c => c.arc === arc.id && ['chord', 'sagitta', 'radius'].includes(c.type));
    const measured = locks.some(c => c.type === type);
    const derived = !measured && locks.length === 2;
    edSub.textContent = measured ? 'Misurata' : derived ? 'Calcolata' : 'Da misurare';
    root.querySelectorAll('[data-metric]').forEach(btn => {
      const key = btn.dataset.metric;
      const locked = locks.some(c => c.type === key);
      btn.setAttribute('aria-pressed', String(key === type));
      btn.dataset.value = (locked ? '✓ ' : '') + lengthText(g[key]);
    });
    q('wallInfo').textContent = 'Sviluppo ' + lengthText(g.length) + ' ' + lengthUnit +
      ' · Angolo ' + fmt(fromRadians(g.angle, angleUnit), 2) + angleSuffix(angleUnit);
    edInput.readOnly = derived;
    editorCard.querySelector('[type="submit"]').disabled = derived;
    edKeypad.hidden = derived;
    q('reading').hidden = !derived;
    if (derived) q('reading').textContent = 'Calcolata dalle due misure. Rimuovine una per cambiare questa quota.';
  }

  function openWall(arc, type = 'chord', reading = false) {
    hideConflict();
    if (!reading) writing.clear();
    const g = wallGeometry(sketch, arc);
    const old = sketch.constraints.find(c => c.arc === arc.id && c.type === type);
    const original = old?.observed ?? old?.value ?? g[type];
    const calibrate = editorCtx?.kind === 'wall' && editorCtx.arc === arc
      ? q('calibrate').checked : fromSurvey || lengthUnit !== 'mm';
    editorCtx = { kind: 'wall', arc, type, original, display: lengthText(original), replace: true };
    edTitle.textContent = 'Parete ad arco';
    edInput.value = editorCtx.display;
    edUnit.textContent = lengthUnit;
    q('wallOptions').hidden = false;
    q('anchorRow').hidden = true;
    q('scaleRow').hidden = q('lengthOptions').hidden = !canCalibrate(sketch);
    q('calibrate').checked = calibrate && canCalibrate(sketch);
    edPresets.replaceChildren();
    if (old) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-ed-chip danger';
      btn.textContent = 'Rimuovi quota';
      btn.onclick = () => change(draft => removeConstraint(draft, old.id), 'Impossibile rimuovere la quota');
      edPresets.appendChild(btn);
    }
    updateWallInfo();
    if (tool === 'dim') setHint(edInput.readOnly ? 'Quota calcolata dalle altre due misure'
      : 'Scegli la quota e scrivi vicino a C, oppure usa il tastierino');
    editorCard.classList.toggle('cp-left', g.handle.x > stage.clientWidth / 2);
    editorCard.classList.add('show');
    render();
  }

  root.querySelectorAll('[data-metric]').forEach(btn => {
    btn.onclick = () => openWall(editorCtx.arc, btn.dataset.metric);
  });

  function resetWallOptions() {
    q('calibrate').disabled = false;
    q('diagMode').hidden = true;
    editorCard.querySelector('[type="submit"]').textContent = 'Applica';
    q('wallOptions').hidden = true;
    edInput.readOnly = false;
    editorCard.querySelector('[type="submit"]').disabled = false;
    edKeypad.hidden = false;
  }

  function openLength(seg, reading = null) {
    if (!seg) return;
    const existing = sketch.constraints.find(c => c.type === 'length' && c.seg === seg.id);
    openConstraintEditor(existing || { type: 'length', seg: seg.id, value: segmentLength(sketch, seg) }, !existing);
    if (reading) showReading(reading.result);
  }

  function showReading(result) {
    const row = q('reading');
    row.hidden = false;
    row.textContent = result?.value ? 'Misura letta · Verifica e premi Applica'
      : result?.alternatives ? 'Lettura incerta · Scegli o digita'
      : result?.partial ? 'Completa i decimali' : 'Misura non letta · Usa il tastierino';
    edInput.value = result?.text || result?.partial || '';
    editorCtx.replace = !result?.partial;
    for (const text of result?.alternatives || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cp-ed-chip';
      button.textContent = text;
      button.onclick = () => {
        edInput.value = text;
        editorCtx.replace = true;
        row.textContent = 'Verifica e premi Applica';
      };
      row.appendChild(button);
    }
    setHint('Controlla la quota evidenziata prima di applicare');
  }

  function updateAnchor() {
    if (!editorCtx?.seg) return;
    q('anchorRow').hidden = q('calibrate').checked;
    root.querySelectorAll('[data-anchor]').forEach(btn => {
      const key = btn.dataset.anchor;
      const active = editorCtx.anchor === key;
      if (key !== 'auto') {
        const a = getPoint(sketch, editorCtx.seg[key]);
        const b = getPoint(sketch, editorCtx.seg[key === 'p1' ? 'p2' : 'p1']);
        const arrows = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];
        const dir = Math.round(Math.atan2(a.y - b.y, a.x - b.x) * 4 / Math.PI);
        const label = key === 'p1' ? 'A' : 'B';
        btn.setAttribute('aria-label', label);
        btn.textContent = label + ' ' + arrows[(dir + 8) % 8];
      }
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    render();
  }

  q('calibrate').onchange = updateAnchor;
  root.querySelectorAll('[data-anchor]').forEach(btn => {
    btn.onclick = () => {
      editorCtx.anchor = btn.dataset.anchor;
      updateAnchor();
    };
  });

  edInput.oninput = () => { if (editorCtx) editorCtx.replace = false; };
  function buildKeypad() {
    edKeypad.innerHTML = '';
    for (const k of '12345⌫67890,') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = k;
      if (k === '⌫' || k === ',') btn.className = 'accent';
      btn.addEventListener('pointerdown', e => e.preventDefault());
      btn.onclick = () => {
        if (editorCtx.replace && k !== '⌫') edInput.value = k === ',' ? '0' : '';
        editorCtx.replace = false;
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
    resetWallOptions();
    const isAngle = c.type === 'angle';
    const isRadius = c.type === 'radius';
    const currentVal = isAngle ? fromRadians(c.value, angleUnit) : displayLength(c.value, lengthUnit, mmPerUnit);
    if (c.type !== 'length' && writing.active) { writing.clear(); render(); }
    q('reading').hidden = true;
    q('lengthOptions').hidden = c.type !== 'length';
    editorCtx = { kind: 'constraint', constraintId: c.id, type: c.type, pending: pending ? c : null };
    editorCtx.replace = true;
    editorCard.classList.remove('cp-left');
    if (c.type === 'length') {
      const seg = getSegment(sketch, c.seg);
      editorCtx.seg = seg;
      editorCtx.anchor = 'auto';
      const calibratable = pending && canCalibrate(sketch);
      q('scaleRow').hidden = !calibratable;
      q('calibrate').checked = calibratable && (fromSurvey || lengthUnit !== 'mm');
      const midX = (getPoint(sketch, seg.p1).x + getPoint(sketch, seg.p2).x) / 2;
      editorCard.classList.toggle('cp-left', midX > stage.clientWidth / 2);
      updateAnchor();
    }
    edTitle.innerHTML = isAngle
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19h16M4 19L16 7"/><path d="M11 19a7 7 0 0 0-2-5"/></svg>Angolo`
      : isRadius
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a9 9 0 0 1 9 9v5"/></svg>Raggio`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 5v14m18-14v14M3 12h18"/></svg>Lunghezza`;
    edSub.textContent = pending ? 'Nuova quota' : c.observed != null ? 'Rilevata · modifica per rifissare' : 'Modifica valore';
    edUnit.textContent = isAngle ? angleSuffix(angleUnit).trim() : lengthUnit;
    editorCtx.original = c.observed ?? c.value;
    edInput.value = isAngle ? fmt(currentVal, 4) : lengthText(editorCtx.original);
    editorCtx.display = edInput.value;
    edPresets.innerHTML = '';
    const chips = isAngle ? (angleUnit === 'gon' ? [25, 50, 75, 100, 150] : [30, 45, 60, 90, 120])
      : isRadius ? [10, 15, 25, 40] : [];
    for (const v of chips) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-ed-chip' + (Math.abs((isAngle ? currentVal : c.value) - v) < 0.5 ? ' active' : '');
      b.textContent = isAngle ? `${v}${angleSuffix(angleUnit)}` : `R${lengthText(v)}`;
      b.onclick = () => { edInput.value = isAngle ? String(v) : lengthText(v); editorCard.requestSubmit(); };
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
    resetWallOptions();
    q('lengthOptions').hidden = q('reading').hidden = true;
    editorCard.classList.remove('cp-left');
    const initR = Math.min(28, Math.round(corner.preview.maxRadius * 0.6));
    editorCtx = {
      kind: 'fillet', replace: true,
      cornerId: corner.preview.cornerId,
      segAId: corner.segA.id,
      segBId: corner.segB.id,
      radius: Math.max(5, initR)
    };
    edTitle.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a9 9 0 0 1 9 9v5"/></svg>Raccordo`;
    edSub.textContent = 'Trascina o imposta';
    edUnit.textContent = lengthUnit;
    edInput.value = lengthText(editorCtx.radius);
    edPresets.innerHTML = '';
    for (const r of [10, 18, 28, 40]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-ed-chip' + (Math.abs(editorCtx.radius - r) < 1 ? ' active' : '');
      b.textContent = `R${lengthText(r)}`;
      b.onclick = () => {
        editorCtx.radius = r;
        edInput.value = lengthText(r);
        render();
        applyActiveFillet(r);
      };
      edPresets.appendChild(b);
    }
    editorCard.classList.add('show');
    render();
  }

  function closeEditor() {
    resetWallOptions();
    writing.clear();
    if (tool === 'dim') setHint(dimHint);
    if (tool === 'diagonal') setHint(diagonalHint);
    editorCtx = null;
    editorCard.classList.remove('show');
    render();
  }

  function applyActiveFillet(radiusVal) {
    if (!editorCtx || editorCtx.kind !== 'fillet') return;
    const preview = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, radiusVal);
    if (!preview) return;
    if (radiusVal > preview.maxRadius) {
      showConflict('Raggio massimo disponibile ' + lengthText(preview.maxRadius) + ' ' + lengthUnit);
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
    if (!Number.isFinite(num) || num <= 0) {
      q('reading').hidden = false;
      q('reading').textContent = 'Inserisci un valore positivo';
      return;
    }
    if (editorCtx.kind === 'diagonal') {
      submitDiagonal(num);
      return;
    }
    if (editorCtx.kind === 'wall') {
      if (edInput.readOnly) return;
      const { arc, type, display, original } = editorCtx;
      if (edInput.value === display && sketch.constraints.some(c =>
          c.arc === arc.id && c.type === type && c.observed != null)) { closeEditor(); return; }
      const next = edInput.value === display ? original : toModel(num);
      const calibrate = q('calibrate').checked && canCalibrate(sketch);
      const scale = calibrate ? mmPerUnit * next / original : mmPerUnit;
      if (!(scale > 0 && Number.isFinite(scale))) return;
      if (change(draft => measureWall(draft, arc.id, type, calibrate ? original : next),
        'Quota incompatibile con la corda o con i vincoli. Disegno invariato.')) {
        setSurveyScale(scale);
        setHint('Misura applicata · Tocca l’arco per le altre quote');
      }
      return;
    }
    if (editorCtx.kind === 'fillet') {
      applyActiveFillet(toModel(num));
      return;
    }
    const { pending, constraintId, original, display } = editorCtx;
    const c = pending || sketch.constraints.find(item => item.id === constraintId);
    if (!c) return;
    const nextVal = edInput.value === display ? original : c.type === 'angle' ? toRadians(num, angleUnit) : toModel(num);
    if (nextVal === c.observed) { closeEditor(); return; }
    const message = 'Quota incompatibile, disegno invariato';
    if (c.type === 'length') {
      const { seg, anchor } = editorCtx;
      const calibrate = q('calibrate').checked && canCalibrate(sketch);
      const scale = calibrate ? nextVal * mmPerUnit / original : mmPerUnit;
      if (!(scale > 0) || !Number.isFinite(scale) || (!calibrate && nextVal < 2)) {
        q('reading').hidden = false;
        q('reading').textContent = 'Misura fuori scala. Controlla l’unità di lunghezza.';
        return;
      }
      const pin = calibrate || anchor === 'auto' ? null : seg[anchor];
      const accepted = change(target => setMeasuredLength(target, seg.id, calibrate ? original : nextVal, pin),
        message, null, true);
      if (accepted) {
        setSurveyScale(scale);
        if (calibrate) setHint('Scala impostata · Scrivi la misura della prossima parete');
      } else {
        q('reading').hidden = false;
        q('reading').textContent = 'Quota incompatibile. Verifica gli estremi fissi e le altre misure.';
      }
      return;
    }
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
    const { id, before } = dragState;
    if (distance(getPoint(before, id), target) >= 3) dragState.moved = true;
    const snap = dragState.moved && dragState.eligible ? snapTarget(sketch, id, target) : null;
    const pos = snap?.point || target;
    const res = dragState.session.move(pos.x, pos.y, !!snap);
    dragState.snap = snap;
    if (snap) {
      snap.invalid = !res.converged || distance(getPoint(sketch, id), pos) > 1 ||
        (snap.type === 'join' && distance(getPoint(sketch, snap.b), pos) > 1);
    }
    target = null;
    lastSolve = res.converged ? { ...dragState.status, elapsedMs: res.elapsedMs } : res;
    activeConflicts = new Set(res.conflicts);
    updateStatus();
    render();
  }

  function endGesture(cancel) {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!cancel && dragState?.wall && dragState.preview) {
      const { wall, preview } = dragState;
      change(draft => bendWall(draft, wall.id, preview.height), 'Curvatura incompatibile con i vincoli');
    }
    if (dragState?.refining) refinement.finish(cancel);
    if (dragState?.survey) survey.finish(cancel, () => pushUndo(cloneSketch(sketch)));
    if (dragState?.session) {
      if (!cancel) moveVertex();
      if (dragState.session.finish(cancel)) {
        pushUndo(dragState.before);
        const snap = dragState.snap;
        if (snap) {
          const draft = snap.invalid ? null : refineTrial(sketch, snap);
          pendingSnap = { ...snap, draft, invalid: !draft };
          q('snapPrompt').textContent = !draft ? 'Aggancio non compatibile con la geometria o i vincoli'
            : snap.type === 'join' ? 'Unire i due vertici?' : 'Collegare il vertice alla parete?';
          if (draft && touchesMeasures(sketch, draft)) q('snapPrompt').textContent += ' Sono coinvolte quote o vincoli.';
          q('snapJoin').disabled = !draft;
          q('snapMenu').hidden = false;
        }
      }
      lastSolve = solveSketch(sketch, { dryRun: true });
      activeConflicts = new Set(lastSolve.conflicts);
      updateStatus();
    }
    if (cancel && dragState?.dragFillet && editorCtx?.kind === 'fillet') {
      editorCtx.radius = dragState.radius;
      edInput.value = lengthText(editorCtx.radius);
    }
    target = null;
    pointer = null;
    if (dragState?.writing) {
      writing.finish(cancel);
      if (['wall', 'diagonal'].includes(editorCtx?.kind) && !writing.active) editorCard.classList.add('show');
    }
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
    if (pendingSnap) { dismissSnap(); render(); }
    if (tool === 'refine') {
      if (refinement.down(pt)) {
        dragState = { refining: true };
        capture(e);
      }
      return;
    }
    if (tool === 'verify') return;
    if (tool === 'diagonal') {
      const label = e.target.dataset.diagLabel;
      if (label) {
        const c = sketch.constraints.find(item => item.id === label);
        if (c) openDiagonal(c);
        return;
      }
      if (editorCtx?.kind === 'diagonal') {
        editorCard.classList.remove('show');
        writing.begin(pt, null, diagonalWritingScene(sketch, editorCtx.diagonal));
        dragState = { writing: true };
        capture(e);
        return;
      }
      const hit = findNearestPoint(sketch, pt.x, pt.y, 22);
      if (!hit || sketch.arcs.some(a => a.cx === hit.id)) return;
      if (!diagonalStart || diagonalStart === hit.id) {
        diagonalStart = diagonalStart ? null : hit.id;
        setHint(diagonalStart ? 'Tocca il secondo vertice' : diagonalHint);
        render();
      } else {
        openDiagonal({ p1: diagonalStart, p2: hit.id, weight: 1 });
      }
      return;
    }
    if (tool === 'ink' || tool === 'straighten') {
      if (survey.begin(pt, tool === 'straighten')) {
        dragState = { survey: true };
        capture(e);
      }
      return;
    }
    if (tool === 'curve' || tool === 'tangent') {
      const arc = nearestWall(pt);
      const seg = findNearestSegment(pt.x, pt.y, 16);
      if (tool === 'curve') {
        const edge = arc || seg;
        if (edge && change(draft => convertWall(draft, edge.id),
          'Rimuovi prima le quote di curvatura, le tangenze o i vincoli sulla retta.')) setTool('move');
      } else if (firstSeg && seg) {
        const id = firstSeg;
        firstSeg = null;
        if (change(draft => toggleTangent(draft, id, seg.id),
          'Servono un vertice condiviso e vincoli compatibili.')) setHint('Tangenza aggiornata · Scegli un arco');
      } else if (arc) {
        firstSeg = arc.id;
        setHint('Ora tocca la retta che condivide un estremo con l’arco');
        render();
      }
      return;
    }
    if (tool === 'move') {
      const wall = nearestWall(pt, true);
      const hitPt = findNearestPoint(sketch, pt.x, pt.y, 18);
      if (wall) {
        const g = wallGeometry(sketch, wall);
        const d = Math.hypot(pt.x - g.handle.x, pt.y - g.handle.y);
        if (!hitPt || d < Math.hypot(pt.x - hitPt.x, pt.y - hitPt.y)) {
          if (sketch.constraints.some(c => c.arc === wall.id && ['radius', 'sagitta', 'tangent'].includes(c.type))) {
            setHint('Curvatura vincolata · Modifica la quota o rimuovi la tangenza');
            return;
          }
          hideConflict();
          closeEditor();
          dragState = { wall, g, offset: g.height - signedHeight(g.a, g.b, pt) };
          capture(e);
          return;
        }
      }
      if (hitPt) {
        const session = beginSketchDrag(sketch, hitPt.id);
        if (!session) return;
        if (editorCtx) closeEditor();
        hideConflict();
        dragState = {
          session, id: hitPt.id,
          eligible: !hitPt.virtual && !sketch.arcs.some(a => a.cx === hitPt.id || (a.isFillet && [a.p1, a.p2].includes(hitPt.id))),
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
      const label = e.target.closest('[data-length]')?.dataset.length;
      hideConflict();
      editorCard.classList.remove('show');
      const selected = editorCtx?.kind === 'wall' && !edInput.readOnly ? editorCtx : null;
      const wallScene = selected && wallWritingScene(sketch, selected.arc, selected.type);
      if (!selected) editorCtx = null;
      writing.begin(pt, label, wallScene);
      dragState = { writing: true };
      capture(e);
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
      const wall = nearestWall(pt);
      if (wall) {
        const { a, b } = wallGeometry(sketch, wall);
        const old = sketch.constraints.find(c => c.arc === wall.id && ['chordH', 'chordV'].includes(c.type));
        const type = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'chordH' : 'chordV';
        change(draft => old ? removeConstraint(draft, old.id) : addConstraint(draft, { type, arc: wall.id }),
          'Allineamento della corda incompatibile');
        return;
      }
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

  function previewBend(pt) {
    const { g, offset } = dragState;
    const h = signedHeight(g.a, g.b, pt) + offset;
    dragState.preview = Math.abs(h) >= 1 && Math.abs(h - g.height) > 0.1
      ? circularWall(g.a, g.b, h) : null;
  }

  stage.addEventListener('pointermove', e => {
    if (pointer != null && pointer !== e.pointerId) return;
    if (tool === 'refine') {
      if (dragState?.refining) refinement.move(getPointerPos(e));
      return;
    }
    if (['dim', 'diagonal', 'verify'].includes(tool) && !dragState?.writing) return;
    if (dragState?.writing || tool === 'ink' || tool === 'straighten') {
      if (!dragState?.survey && !dragState?.writing) return;
      const input = dragState.writing ? writing : survey;
      const samples = e.getCoalescedEvents?.();
      const bounds = stage.getBoundingClientRect();
      for (const sample of samples?.length ? samples : [e]) {
        input.move({ x: sample.clientX - bounds.left, y: sample.clientY - bounds.top });
      }
      if (dragState.survey && !frame) frame = requestAnimationFrame(() => { frame = 0; survey.drawLive(); });
      return;
    }
    const pt = getPointerPos(e);
    if (dragState?.wall) {
      previewBend(pt);
      render();
      return;
    }
    if (dragState?.dragFillet && editorCtx?.kind === 'fillet') {
      const prev = computeCornerFillet(sketch, editorCtx.segAId, editorCtx.segBId, editorCtx.radius);
      if (prev) {
        const d = Math.hypot(pt.x - prev.corner.x, pt.y - prev.corner.y);
        const sinH = Math.sin(prev.angleRad * 0.5);
        const r = d / Math.max(0.25, (1 / sinH) - 1);
        editorCtx.radius = Math.max(4, Math.min(prev.maxRadius, r));
        edInput.value = lengthText(editorCtx.radius);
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
    const nextCorner = tool === 'fillet' ? (findNearestCorner(pt.x, pt.y, 28)?.point.id || null) : null;
    const nextSeg = nextPt || nextCorner ? null : (findNearestSegment(pt.x, pt.y, 14)?.id || null);
    if (nextPt !== hover.pointId || nextSeg !== hover.segId || nextCorner !== hover.cornerId) {
      hover = { pointId: nextPt, segId: nextSeg, cornerId: nextCorner };
      render();
    }
  });

  stage.addEventListener('pointerup', e => {
    if (pointer !== e.pointerId) return;
    const pt = getPointerPos(e);
    if (dragState?.wall) previewBend(pt);
    if (dragState?.refining) refinement.move(pt);
    if (dragState?.survey) survey.move(pt);
    if (dragState?.writing) writing.move(pt);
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

  function drawSnap(container) {
    const snap = dragState?.snap || pendingSnap;
    if (!snap && !dragState?.session) return;
    const p = snap?.point || getPoint(sketch, dragState.id);
    const color = !snap ? '#d97706' : snap.invalid ? '#dc2626' : snap.type === 'join' ? '#059669' : '#0284c7';
    svgEl('circle', { cx: p.x, cy: p.y, r: 12, stroke: color, fill: color + '22',
      'stroke-width': 3, 'pointer-events': 'none', 'data-snap': snap?.type || 'free' }, container);
  }

  function render() {
    if (!sketch) return;
    const display = refinement.draft || network.preview || sketch;
    q('refineUndo').disabled = !history.length;
    const hasDiagonals = display.constraints.some(c => c.type === 'diagonal');
    const toggle = q('visibility');
    toggle.hidden = !hasDiagonals || tool === 'verify' || tool === 'diagonal';
    toggle.setAttribute('aria-pressed', String(showDiagonals));
    toggle.querySelector('span').textContent = showDiagonals ? 'Nascondi D' : 'Mostra D';
    const moving = hasDiagonals && showDiagonals ? null : dragState?.session?.component;
    if (!moving) {
      stage.replaceChildren();
      const labelWidth = Math.max(32, ...display.constraints.filter(c => c.type === 'length')
        .map(c => (lengthText(c.value).length + lengthUnit.length + 1) * 3.6 + 6));
      scene = measurementScene(display, stage.clientWidth, stage.clientHeight, labelWidth);
      drawSketch(display, stage);
      if (hasDiagonals || tool === 'diagonal' || tool === 'verify') drawNetwork(display);
      survey.draw();
      writing.draw();
      refinement.draw();
      drawSnap(stage);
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
    drawSnap(dragState.layer);
  }

  function drawNetwork(current) {
    const group = svgEl('g', { 'pointer-events': 'none' }, stage);
    const mark = (p, color) => svgEl('circle', { cx: p.x, cy: p.y, r: 11,
      fill: 'none', stroke: color, 'stroke-width': 2.5 }, group);
    if (diagonalStart) mark(getPoint(current, diagonalStart), '#7c3aed');
    if (tool === 'verify') {
      for (const p of current.points) {
        if (network.flexible?.has(p.id) && !current.arcs.some(a => a.cx === p.id)) mark(p, '#d97706');
      }
    }
    if (!showDiagonals && tool !== 'verify') return;
    const editing = editorCtx?.diagonal;
    const rows = networkReadings(current);
    if (editing && !editing.id) rows.push({ ...editing, type: 'diagonal', name: '' });
    const occupied = [];
    for (const row of rows) {
      const diagonal = row.type === 'diagonal';
      if (!diagonal && tool !== 'verify') continue;
      const a = getPoint(current, row.p1), b = getPoint(current, row.p2);
      const active = editing ? row.id === editing.id : row.id === network.selected;
      const color = active ? '#7c3aed' : row.weight === -1 ? '#047857' : diagonal ? '#5753ba' : '#075985';
      if (diagonal || active) svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: color, 'stroke-width': active ? 3 : 1.5, 'stroke-dasharray': diagonal ? '7 5' : 'none' }, group);
      if (active) { mark(a, color); mark(b, color); }
      if (!row.id || editing) continue;
      const label = row.name + (row.pending ? '…' : '') + (diagonal && tool !== 'verify' ? ' · ' + lengthText(row.observed) + ' ' + lengthUnit : '');
      const w = Math.max(32, label.length * 7 + 16);
      const x = (a.x + b.x) / 2;
      let y = (a.y + b.y) / 2 - 14;
      while (occupied.some(p => Math.abs(x - p.x) < (w + p.w) / 2 && Math.abs(y - p.y) < 25)) y += 27;
      occupied.push({ x, y, w });
      const hit = tool === 'diagonal' && diagonal ? { 'data-diag-label': row.id } : {};
      svgEl('rect', { x: x - w / 2, y: y - 12, width: w, height: 24, rx: 7,
        stroke: color, fill: active ? color : '#fff', ...hit }, group);
      svgEl('text', { x, y: y + 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 650,
        fill: active ? 'white' : color, ...hit }, group).textContent = label;
    }
  }

  function drawWall(current, arc, geom, overlay) {
    const moving = dragState?.wall?.id === arc.id;
    const g = moving && dragState.preview || wallGeometry(current, arc);
    const editing = editorCtx?.arc?.id === arc.id;
    const selected = editing || moving || firstSeg === arc.id || writing.segment?.arc?.id === arc.id;
    const color = selected ? '#0284c7' : '#1e293b';
    svgEl('path', { d: wallPath(g), 'data-wall': arc.id, fill: 'none', stroke: color,
      'stroke-width': selected ? 3 : 2.2, 'stroke-linecap': 'round' }, geom);
    const locks = current.constraints.filter(c => c.arc === arc.id);
    const locked = locks.some(c => ['sagitta', 'radius', 'tangent'].includes(c.type));
    const guide = (a, b, type) => {
      const current = editorCtx?.type === type || moving && type === 'sagitta';
      svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: current ? '#0369a1' : '#94a3b8', 'stroke-width': current ? 2 : 1.4,
        'stroke-dasharray': current ? 'none' : '5 4' }, overlay);
    };
    if (editing || moving) {
      guide(g.a, g.b, 'chord');
      if (editorCtx?.type === 'radius') guide(g.center, g.handle, 'radius');
      else guide(g.mid, g.handle, 'sagitta');
      for (const [p, label] of [[g.a, 'A'], [g.b, 'B']]) {
        svgEl('text', { x: p.x, y: p.y - 12, 'text-anchor': 'middle', 'font-size': 13,
          'font-weight': 700, fill: '#0369a1' }, overlay).textContent = label;
      }
    }
    if (tool === 'move' || editing) {
      const h = svgEl('g', { 'data-handle': arc.id, style: 'cursor:' + (locked ? 'default' : 'grab') }, overlay);
      svgEl('circle', { cx: g.handle.x, cy: g.handle.y, r: 10, fill: locked ? '#64748b' : '#0369a1' }, h);
      svgEl('text', { x: g.handle.x, y: g.handle.y + 4, 'text-anchor': 'middle', 'font-size': 12,
        'font-weight': 700, fill: 'white' }, h).textContent = 'C';
    }
    const names = { chord: 'Corda', sagitta: 'f', radius: 'R', chordH: 'H', chordV: 'V', tangent: 'T' };
    const label = locks.map(c => names[c.type] + (c.value ? ' ' + lengthText(c.value) + ' ' + lengthUnit : '')).join(' · ');
    if (label && !editing && !moving) {
      const y = g.handle.y + (g.handle.y > g.mid.y ? 29 : -24);
      const w = label.length * 7 + 16;
      const group = svgEl('g', { style: 'cursor:pointer' }, overlay);
      svgEl('rect', { x: g.handle.x - w / 2, y: y - 14, width: w, height: 21, rx: 6, fill: '#e0f2fe' }, group);
      svgEl('text', { x: g.handle.x, y, 'text-anchor': 'middle', 'font-size': 12,
        'font-weight': 600, fill: '#075985' }, group).textContent = label;
      if (tool === 'dim' || tool === 'move') group.addEventListener('pointerdown', e => {
        if (pointer != null || e.button !== 0) return;
        e.stopPropagation();
        openWall(arc, locks.find(c => c.value)?.type);
      });
    }
  }

  function drawSketch(current, container) {
    const gDims = svgEl('g', {}, container);
    const gGeom = svgEl('g', {}, container);
    const gBadges = svgEl('g', { 'pointer-events': tool === 'dim' ? 'none' : 'auto' }, container);
    const gPts = svgEl('g', {}, container);
    const gPreview = svgEl('g', {}, container);

    for (const seg of current.segments) {
      const a = getPoint(current, seg.p1);
      const b = getPoint(current, seg.p2);
      if (!a || !b) continue;
      const selected = editorCtx?.seg?.id === seg.id || writing.segment?.id === seg.id;
      const isFirst = firstSeg === seg.id || selected;
      const conflict = selected && lastSolve.status === 'conflict';
      const isHover = hover.segId === seg.id;
      svgEl('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        stroke: conflict ? '#e11d48' : isFirst ? '#0284c7' : (isHover ? '#0ea5e9' : '#1e293b'),
        'stroke-width': isFirst || isHover ? 3 : 2.2,
        'stroke-linecap': 'round'
      }, gGeom);
    }

    for (const arc of current.arcs) {
      if (!arc.isFillet) {
        drawWall(current, arc, gGeom, gPreview);
        continue;
      }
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
        const radiusLabel = 'R ' + lengthText(arc.r) + ' ' + lengthUnit;
        const radiusWidth = Math.max(44, radiusLabel.length * 7 + 12);
        svgEl('rect', {
          x: lx - radiusWidth / 2, y: ly - 10, width: radiusWidth, height: 20, rx: 6,
          fill: isBad ? '#ffe4e6' : '#ffffff', stroke: col, 'stroke-width': 1.1
        }, grp);
        const txt = svgEl('text', {
          x: lx, y: ly + 4, 'text-anchor': 'middle', 'font-size': 11,
          'font-weight': 650, fill: isBad ? '#be123c' : '#075985'
        }, grp);
        txt.textContent = radiusLabel;
        grp.addEventListener('pointerdown', e => { e.stopPropagation(); openConstraintEditor(radC); });
      }
    }

    for (const c of current.constraints) {
      const isBad = activeConflicts.has(c.id);
      const col = isBad ? '#e11d48' : '#0284c7';
      if (c.type === 'length') {
        const seg = getSegment(current, c.seg);
        const layout = scene.byId.get(c.seg);
        if (!seg || !layout) continue;
        const g = dragState?.session
          ? computeDimensionLineGeometry({ points: [getPoint(current, seg.p1), getPoint(current, seg.p2)], isShape: true },
            { offset: layout.offset, referenceFlipped: layout.flipped })
          : layout;
        if (!g) continue;
        const grp = svgEl('g', { style: 'cursor:pointer', 'data-length': c.seg }, gDims);
        const line = (a, b, opacity = 1) => svgEl('line', {
          x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: col, 'stroke-opacity': opacity, 'stroke-width': 1.25
        }, grp);
        line(g.extAStart, g.extAEnd, 0.45);
        line(g.extBStart, g.extBEnd, 0.45);
        line(g.dimStart, g.dimEnd);
        line(g.tickA1, g.tickA2);
        line(g.tickB1, g.tickB2);
        const { labelX: mx, labelY: my } = g;
        const lbl = lengthText(c.value) + ' ' + lengthUnit;
        const badge = svgEl('g', { transform: `rotate(${g.angleRad * 180 / Math.PI} ${mx} ${my})` }, grp);
        const w = Math.max(50, lbl.length * 7.2 + 12);
        svgEl('rect', {
          x: mx - w / 2, y: my - 10, width: w, height: 20, rx: 6,
          fill: isBad ? '#e11d48' : '#ffffff', stroke: col, 'stroke-width': 1.15
        }, badge);
        const t = svgEl('text', {
          x: mx, y: my + 4, 'text-anchor': 'middle', 'font-size': 11,
          'font-weight': 650, fill: isBad ? '#ffffff' : '#075985'
        }, badge);
        t.textContent = lbl;
        if (tool !== 'dim') grp.addEventListener('pointerdown', e => { e.stopPropagation(); openLength(seg); });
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

    if (editorCtx?.seg && !q('anchorRow').hidden) {
      for (const key of ['p1', 'p2']) {
        const p = getPoint(current, editorCtx.seg[key]);
        if (!p) continue;
        const chosen = editorCtx.anchor === key;
        svgEl('circle', { cx: p.x, cy: p.y, r: 12, fill: chosen ? '#0369a1' : '#fff',
          stroke: '#0369a1', 'stroke-width': 2 }, gPreview);
        const text = svgEl('text', { x: p.x, y: p.y + 4, 'text-anchor': 'middle',
          'font-size': 12, 'font-weight': 700, fill: chosen ? '#fff' : '#0369a1' }, gPreview);
        text.textContent = key === 'p1' ? 'A' : 'B';
      }
    }

    for (const p of current.points) {
      const isArcCenter = current.arcs.some(a => a.cx === p.id);
      const isFixed = current.constraints.some(c => c.type === 'fixed' && c.p === p.id);
      const isHov = hover.pointId === p.id || hover.cornerId === p.id;
      if (isArcCenter) {
        if (current.arcs.some(a => a.cx === p.id && !a.isFillet)) continue;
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
      } else if (tuning.open) {
        tuning.close();
      } else if (pendingSnap) {
        dismissSnap();
        render();
      } else if (tool === 'refine') {
        if (refinement.previewing || refinement.selected) { refinement.reset(); render(); }
        else setTool('move');
      } else if (tool === 'straighten') {
        setTool('ink');
      } else if (tool === 'verify') {
        setTool('move');
      } else if (editorCtx || writing.active || firstSeg || lineStart || diagonalStart) {
        diagonalStart = null;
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
    tuning.close();
    cancelGesture();
    writing.clear();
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

export function mountDevelopmentDemo(parent) {
  if (import.meta.env.DEV) return mountParametricDemo(parent, { showCloseButton: false });
}

export function openParametricDemoOverlay(angleUnit = 'deg', onAngleUnit = null, options = {}) {
  if (options.authorized?.() !== true) return null;
  if (activeOverlay) return activeOverlay;
  activeOverlay = mountParametricDemo(document.body, {
    ...options, showCloseButton: true, angleUnit, onAngleUnit,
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
