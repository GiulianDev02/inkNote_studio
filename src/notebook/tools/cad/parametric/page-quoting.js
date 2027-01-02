import { state } from '../../../../shared/core/state.js';
import { isAnyModalOpen } from '../../../../shared/ui-components/modal.js';
import { resolveRecognitionPhysScale } from '../../shapes/recognition-scale.js';
import { createMeasurementInk } from './measurement-ink.js';
import { renderPageWalls, wallHit, wallScene } from './page-wall-layer.js';
import { angleAt, angleGeometry, constraintAction, pageWritingScene, pairTarget } from './page-dimensions.js';
import { getSegment } from './model.js';
import { prepareCadCommand } from './commands.js';
import { svgEl } from './page-survey.js';

const tools = {
  length: ['Lunghezza', 'Scrivi la misura al centro della parete o toccala per digitarla'],
  angle: ['Angolo', 'Scrivi dentro l’angolo, tocca lo spigolo oppure scegli due lati'],
  horizontal: ['Orizzontale', 'Tocca una parete per imporre o togliere l’orizzontale'],
  vertical: ['Verticale', 'Tocca una parete per imporre o togliere la verticale'],
  parallel: ['Parallele', 'Tocca due pareti per imporre o togliere il parallelismo'],
  perpendicular: ['Perpendicolari', 'Tocca due pareti per imporre o togliere la perpendicolarità'],
  pin: ['Punto fisso', 'Tocca un vertice per bloccarlo o sbloccarlo']
};

export function createPageQuoting(hint, publish, edit, profile, authorized) {
  const dock = document.createElement('div');
  dock.className = 'inkcad-survey inkcad-refine inkcad-quoting';
  dock.hidden = true;
  dock.setAttribute('role', 'toolbar');
  document.getElementById('viewport').after(dock);
  const stage = svgEl('svg', { class: 'inkcad-preview', width: '100%', height: '100%', 'aria-hidden': 'true' });
  let page, base, mode, tool, first, ink, scale, scene, hit, lines, view, origin, radius;
  const isMeasure = key => key === 'length' || key === 'angle';
  const message = text => { hint.textContent = text; };

  function clear() {
    ink?.clear();
    ink = null;
    stage.replaceChildren();
    stage.remove();
    first = null;
    if (page) renderPageWalls(page);
  }

  function select(key) {
    clear();
    tool = key;
    base = page.inkCad;
    for (const btn of dock.children) btn.setAttribute('aria-pressed', String(btn.dataset.action === key));
    message(base ? tools[key][1] : 'Prima ricostruisci uno schizzo o disegna una linea');
  }

  function open(target, next) {
    clear();
    page = target;
    mode = next;
    dock.hidden = false;
    dock.setAttribute('aria-label', mode === 'quote' ? 'Quota' : 'Vincoli geometrici');
    dock.replaceChildren();
    for (const [key, [label, help]] of Object.entries(tools)) {
      if (isMeasure(key) !== (mode === 'quote')) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = key;
      button.title = help;
      button.textContent = label;
      button.onclick = () => select(key);
      dock.append(button);
    }
    select(mode === 'quote' ? 'length' : 'horizontal');
  }

  function close() {
    clear();
    page = base = scene = hit = lines = view = null;
    dock.hidden = true;
  }

  function valid() {
    return page && page === state.pages[state.activePageIndex] && base && page.inkCad === base &&
      authorized() && !isAnyModalOpen();
  }

  function suggest(target, result) {
    if (!valid()) return clear();
    const data = target.type === 'angle' ? { angle: target } : { line: lines.find(l => l.seg.id === target.id) };
    select(tool);
    edit(page, { ...data, reading: result ?? null });
  }

  function tap() {
    if (!valid()) return;
    if (tool === 'length') {
      if (hit.line || hit.arc) {
        select(tool);
        edit(page, hit);
      } else message(tools.length[1]);
      return;
    }
    if (tool === 'angle') {
      const pair = first ? pairTarget(base, getSegment(base, first), hit.line?.seg) :
        hit.vertex ? angleAt(base, lines, view, origin, 0, hit.vertex.id) :
          !hit.line && ((state.cadShowDimensions !== false && base.constraints.find(c => {
            if (c.type !== 'angle' || !lines.some(l => l.seg.id === c.segA) || !lines.some(l => l.seg.id === c.segB)) return false;
            const label = angleGeometry(base, c, view).label;
            return Math.hypot(label.x - origin.x, label.y - origin.y) <= radius;
          })) || angleAt(base, lines, view, origin, 86));
      if (pair) {
        select(tool);
        edit(page, { angle: pair });
        return;
      }
      if (!first && hit.line && !hit.vertex) return chooseFirst(hit.line.seg.id);
      select(tool);
      message('Seleziona due pareti distinte toccando il centro di ciascuna');
      return;
    }
    const op = constraintAction(base, tool, hit, first);
    if (op?.selected) return chooseFirst(op.selected);
    if (!op) return select(tool);
    const tx = prepareCadCommand(base, op);
    const removed = tx.preview && tx.preview.constraints.length < base.constraints.length;
    const ok = publish(page, base, tx);
    select(tool);
    message(!ok ? 'Vincolo incompatibile con la geometria o con le quote' :
      (removed ? 'Vincolo rimosso' : 'Vincolo applicato') + ' · ' + tools[tool][1]);
  }

  function chooseFirst(id) {
    first = id;
    renderPageWalls(page, base, null, id);
    message('Tocca la seconda parete');
  }

  function begin(target, nextView, client, pixels) {
    if (page !== target) open(target, mode);
    if (base !== page.inkCad) select(tool);
    if (!valid()) return false;
    view = nextView;
    origin = view.screenToPage(client);
    radius = view.screenRadiusToPage(pixels);
    hit = wallHit(base, view, client, pixels, state.cadShowDimensions !== false);
    if (!isMeasure(tool)) return true;
    const nextScale = resolveRecognitionPhysScale({ scale: 1 / view.screenRadiusToPage(1),
      platform: state.platform, physicalDensityRatio: state.platform?.physicalDensityRatio });
    if (scale !== nextScale) select(tool);
    scale = nextScale;
    lines = wallScene(base, view, 'mm');
    if (tool === 'angle') {
      const pair = !first && angleAt(base, lines, view, origin, 86);
      // Riga orizzontale temporanea: non fa parte delle pareti salvate.
      scene = { lines: pair ? [{ seg: pair, isShape: true, points: [
        { x: origin.x - 60, y: origin.y }, { x: origin.x + 60, y: origin.y }
      ] }] : [] };
    } else scene = pageWritingScene(lines, state.cadShowDimensions !== false);
    if (!ink) {
      page.wrapper.append(stage);
      ink = createMeasurementInk({
        stage, svgEl, profile, tap, suggest, getScene: () => scene, physScale: scale,
        hint: text => message(tool === 'angle' && !ink.active ? 'Angolo non individuato · Tocca i due lati' : text)
      });
    }
    ink.begin(origin);
    return true;
  }

  function finish(cancel, dragged) {
    if (!isMeasure(tool)) {
      if (!cancel && !dragged) tap();
      return;
    }
    ink?.finish(cancel);
    stage.replaceChildren();
    ink?.draw();
  }

  return {
    open, close, begin, finish,
    move(pt) { ink?.move(pt); },
    reset() { if (page) select(tool); },
    get page() { return page; },
    get pending() { return !!first || ink?.active; },
    dispose() { close(); dock.remove(); }
  };
}
