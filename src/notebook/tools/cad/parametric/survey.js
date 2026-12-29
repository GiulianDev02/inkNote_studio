import { distancePointToSegment, addPoint, addSegment, addConstraint } from './model.js';
import { straighten, DEFAULT_STRAIGHTEN } from './straighten.js';
import { angleSuffix, fromRadians, toRadians } from '../cad-angle.js';

export function appendProposal(draft, proposal) {
  const ids = new Map(proposal.points.map(p => [p, addPoint(draft, p.x, p.y).id]));
  const segments = new Map();
  for (const line of proposal.lines) {
    segments.set(line, addSegment(draft, ids.get(line.a), ids.get(line.b)).id);
  }
  for (const { p, host } of proposal.links) {
    addConstraint(draft, { type: 'pointOnLine', p: ids.get(p), seg: segments.get(host) });
  }
}

export function insideArea(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) &&
      point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const controls = [
  ['minLength', 'Lunghezza minima', 8, 80, 1],
  ['join', 'Distanza di unione', 0, 24, 1],
  ['corner', 'Soglia spigoli', 2, 14, 1],
  ['error', 'Errore ammesso', 1, 8, 0.5],
  ['degrees', 'Tolleranza angolare', 0, 5, 0.25]
];

export const surveyMarkup = `
  <section class="cp-survey" data-role="survey" aria-label="Raddrizza schizzo" hidden>
    <div role="status" data-role="summary"></div>
    <div class="cp-actions">
      <button type="button" data-role="all">Tutto</button>
      <button type="button" data-role="area">Area</button>
      <button type="button" data-role="tune" aria-expanded="false">Regola</button>
      <button type="button" data-role="cancelSurvey">Annulla</button>
      <button type="button" data-role="applySurvey" disabled>Applica</button>
    </div>
    <div class="cp-tuning" data-role="tuning" hidden>
      ${controls.map(([key, label, min, max, step]) => `
        <label>${label}<output data-value="${key}"></output>
          <input type="range" min="${min}" max="${max}" step="${step}" data-setting="${key}">
        </label>`).join('')}
      <label><input type="checkbox" data-setting="square"> Correggi angoli retti</label>
      <label><input type="checkbox" data-setting="merge"> Unisci allineati</label>
      <button type="button" data-role="defaults">Ripristina valori</button>
    </div>
  </section>`;

export function createSurvey({ q, svgEl, stage, getAngleUnit, render, apply, exit }) {
  const panel = q('survey');
  const settings = { ...DEFAULT_STRAIGHTEN };
  const excluded = new Set();
  let selected = null, proposal = null;
  let ink = [];
  let live = null;

  function updateControls() {
    panel.querySelectorAll('[data-setting]').forEach(input => {
      const key = input.dataset.setting, value = settings[key];
      if (input.type === 'checkbox') {
        input.checked = value;
        return;
      }
      input.value = value;
      const unit = getAngleUnit();
      const out = panel.querySelector('[data-value="' + key + '"]');
      out.value = key === 'degrees'
        ? Number(fromRadians(toRadians(value, 'deg'), unit).toFixed(2)).toLocaleString('it-IT') + angleSuffix(unit)
        : String(value).replace('.', ',') + ' px';
      input.setAttribute('aria-valuetext', out.value);
      if (key === 'degrees') input.disabled = !settings.square;
    });
  }

  function refresh() {
    proposal = selected ? straighten(selected, settings, excluded) : null;
    const uncertain = proposal?.lines.filter(l => l.sources.some(s => s.uncertain)).length;
    q('summary').textContent = !ink.length ? 'Usa Schizzo per disegnare a mano libera'
      : !selected ? 'Circonda i tratti interi oppure scegli Tutto'
      : !selected.length ? 'Nessun tratto intero. Ripeti la selezione.'
      : !proposal.candidates.length ? 'Nessun segmento. Regola le soglie o cambia area.'
      : `${proposal.lines.length} segmenti · ${proposal.points.length} vertici · ${uncertain} incerti`;
    q('applySurvey').disabled = !proposal?.lines.length;
    q('all').disabled = !ink.length;
    q('area').disabled = !ink.length;
    q('tune').disabled = !ink.length;
    q('area').setAttribute('aria-pressed', String(!selected));
    render();
  }

  function select(strokes) {
    selected = strokes;
    excluded.clear();
    refresh();
  }

  function toggleAt(pt) {
    let best = 15, key;
    for (const c of proposal.candidates) {
      const { dist } = distancePointToSegment(pt.x, pt.y, c.a, c.b);
      if (dist < best) { best = dist; key = c.key; }
    }
    if (key === undefined) return;
    if (!excluded.delete(key)) excluded.add(key);
    refresh();
  }

  panel.querySelectorAll('[data-setting]').forEach(input => {
    input.oninput = () => {
      const key = input.dataset.setting;
      settings[key] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
      updateControls();
      refresh();
    };
  });
  q('defaults').onclick = () => {
    Object.assign(settings, DEFAULT_STRAIGHTEN);
    updateControls();
    refresh();
  };
  q('tune').onclick = () => {
    q('tuning').hidden = !q('tuning').hidden;
    q('tune').setAttribute('aria-expanded', String(!q('tuning').hidden));
  };
  q('all').onclick = () => select(ink);
  q('area').onclick = () => select(null);
  q('cancelSurvey').onclick = exit;
  q('applySurvey').onclick = () => {
    if (!proposal?.lines.length || live) return;
    const chosen = new Set(selected);
    const remainder = ink.filter(stroke => !chosen.has(stroke)).concat(proposal.rest);
    apply(proposal, remainder);
  };

  function path(points, color, dashed = false) {
    return svgEl('polyline', {
      points: points.map(p => p.x + ',' + p.y).join(' '),
      fill: dashed ? '#0284c713' : 'none', stroke: color,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      'stroke-dasharray': dashed ? '6 4' : 'none', 'stroke-width': 2
    }, stage);
  }

  function drawLive() {
    if (!live) return;
    if (!live.element?.isConnected) {
      live.element = path([], live.area ? '#0284c7' : '#334155', live.area);
      live.drawn = 0;
    }
    // Aggiungi solo i nuovi campioni, senza ricreare l'intera pianta a ogni frame.
    while (live.drawn < live.points.length) {
      const p = live.points[live.drawn++];
      const sample = stage.createSVGPoint();
      sample.x = p.x;
      sample.y = p.y;
      live.element.points.appendItem(sample);
    }
  }

  return {
    drawLive,
    get ink() { return ink; },
    set ink(value) { ink = value; },
    updateControls,
    activate(enabled) {
      panel.hidden = !enabled;
      q('tuning').hidden = true;
      q('tune').setAttribute('aria-expanded', 'false');
      selected = proposal = null;
      if (enabled) {
        updateControls();
        select(null);
      }
    },
    begin(pt, area) {
      if (area && !ink.length) return false;
      if (area && proposal?.candidates.length) {
        toggleAt(pt);
        return false;
      }
      live = { points: [pt], area };
      return true;
    },
    move(pt) {
      if (!live) return;
      const last = live.points.at(-1);
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.6) live.points.push(pt);
    },
    finish(cancel, saveUndo) {
      if (!live) return;
      const { points, area } = live;
      live = null;
      if (cancel) return;
      if (area) {
        select(ink.filter(stroke => stroke.every(p => insideArea(p, points))));
      } else if (points.length > 1) {
        saveUndo();
        ink = [...ink, points];
      }
    },
    draw() {
      const chosen = new Set(selected);
      for (const points of ink) path(points, chosen.has(points) ? '#adbac8' : '#334155');
      drawLive();
      if (!proposal) return;
      for (const line of proposal.lines) {
        path([line.a, line.b], line.sources.some(c => c.uncertain) ? '#d97706' : '#0284c7');
      }
      for (const p of proposal.points) {
        svgEl('circle', { cx: p.x, cy: p.y, r: 4, fill: '#fff', stroke: '#0284c7', 'stroke-width': 2 }, stage);
      }
    }
  };
}
