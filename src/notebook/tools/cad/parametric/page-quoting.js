import { state } from '../../../../shared/core/state.js';
import { isAnyModalOpen } from '../../../../shared/ui-components/modal.js';
import { resolveRecognitionPhysScale } from '../../shapes/recognition-scale.js';
import { createMeasurementInk } from './measurement-ink.js';
import { arcScene, renderPageWalls, wallHit, wallScene } from './page-wall-layer.js';
import { arcMetrics, curveWritingScene, filletTarget } from './page-curves.js';
import { angleAt, angleGeometry, constraintAction, pageWritingScene, pairTarget } from './page-dimensions.js';
import { getArc, getSegment } from './model.js';
import { prepareCadCommand } from './commands.js';
import { svgEl } from './page-survey.js';
import { diagonalAt, networkLayout, pageDiagonalScene } from './page-network.js';
import { renderNetwork } from './page-verification.js';

const tools = {
  convert: ['Retta ↔ arco', 'Tocca una retta per curvarla o un arco per raddrizzarlo'],
  tangent: ['Tangente', 'Tocca un arco e poi la retta adiacente per imporre o togliere la tangenza'],
  fillet: ['Raccordo', 'Tocca uno spigolo o due pareti unite · Tocca un raccordo per modificarne il raggio'],
  length: ['Lunghezza', 'Scrivi la misura al centro della parete o toccala per digitarla'],
  angle: ['Angolo', 'Scrivi dentro l’angolo, tocca lo spigolo oppure scegli due lati'],
  diagonal: ['Diagonale', 'Tocca due vertici per una nuova lettura o una sigla D per modificarla'],
  ...Object.fromEntries(Object.entries(arcMetrics).map(([key, label]) =>
    [key, [label, label + ' · Scrivi vicino al centro dell’arco o toccalo per digitare']])),
  horizontal: ['Orizzontale', 'Tocca una parete per imporre o togliere l’orizzontale'],
  vertical: ['Verticale', 'Tocca una parete per imporre o togliere la verticale'],
  parallel: ['Parallele', 'Tocca due pareti per imporre o togliere il parallelismo'],
  perpendicular: ['Perpendicolari', 'Tocca due pareti per imporre o togliere la perpendicolarità'],
  pin: ['Punto fisso', 'Tocca un vertice per bloccarlo o sbloccarlo']
};

const groups = {
  curves: ['convert', 'tangent', 'fillet'],
  quote: ['length', 'angle', 'diagonal', ...Object.keys(arcMetrics)],
  constraints: ['horizontal', 'vertical', 'parallel', 'perpendicular', 'pin']
};

export function createPageQuoting(hint, publish, edit, profile, authorized, setMode) {
  const dock = document.createElement('div');
  dock.className = 'inkcad-survey inkcad-refine inkcad-quoting';
  dock.hidden = true;
  dock.setAttribute('role', 'toolbar');
  document.getElementById('viewport').after(dock);
  const stage = svgEl('svg', { class: 'inkcad-preview', width: '100%', height: '100%', 'aria-hidden': 'true' });
  let page, base, mode, tool, first, ink, scale, scene, hit, lines, view, origin, radius;
  let pair = null;
  const keypad = document.createElement('button');
  keypad.type = 'button';
  keypad.dataset.keypad = '';
  keypad.textContent = 'Tastierino';
  keypad.onclick = () => { if (pair && valid()) openDiagonal(pair); };
  const message = text => { hint.textContent = text; };

  function clear() {
    ink?.clear();
    ink = null;
    stage.replaceChildren();
    stage.remove();
    first = pair = null;
    keypad.remove();
    if (page) renderPageWalls(page);
  }

  function select(key) {
    clear();
    tool = key;
    base = page.inkCad;
    if (key === 'diagonal' && base) renderNetwork(page, base);
    for (const btn of dock.children) btn.setAttribute('aria-pressed', String(btn.dataset.action === key));
    message(base ? tools[key][1] : 'Prima ricostruisci uno schizzo o disegna una linea');
  }

  function open(target, next) {
    clear();
    page = target;
    mode = next;
    dock.hidden = false;
    dock.setAttribute('aria-label', { quote: 'Quota', constraints: 'Vincoli geometrici', curves: 'Curve e raccordi' }[mode]);
    dock.replaceChildren();
    for (const key of groups[mode]) {
      const [label, help] = tools[key];
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = key;
      button.title = help;
      button.textContent = label;
      button.onclick = () => select(key);
      dock.append(button);
    }
    select(groups[mode][0]);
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
    if (target.diagonal) return openDiagonal(target.diagonal, result ?? null);
    const data = target.arc ? target : target.type === 'angle' ? { angle: target }
      : { line: lines.find(l => l.seg.id === target.id) };
    select(tool);
    edit(page, { ...data, reading: result ?? null });
  }

  function curveTap() {
    const arc = hit.arc;
    const line = hit.line?.seg;
    if (tool === 'fillet') {
      const target = filletTarget(base, hit, first, 20 * view.mmPerPagePx);
      if (target?.selected) return chooseFirst(target.selected);
      select(tool);
      if (target) edit(page, target);
      else message('Scegli uno spigolo comune a due sole pareti dritte dello stesso livello');
      return;
    }
    if (tool === 'convert') {
      const edge = arc ?? line;
      if (!edge) return;
      if (edge.isFillet) return message('Un raccordo non è una parete curva. Usa Raccordo per modificarlo.');
      if (!publish(page, base, prepareCadCommand(base, { type: 'convert', id: edge.id }))) {
        return message(arc ? 'Rimuovi prima raggio, freccia o tangenze' :
          'Controlla i vincoli sulla parete, le giunzioni a T e i raccordi');
      }
      setMode('move');
      return;
    }
    if (!first) {
      if (!arc || arc.isFillet) return message('Scegli prima un arco che non sia un raccordo');
      chooseFirst(arc.id);
      return message('Tocca la retta che condivide un estremo con l’arco');
    }
    const selected = getArc(base, first);
    if (!line || selected?.layerId !== line.layerId) {
      select(tool);
      return message('Scegli un arco e una retta adiacente sullo stesso livello');
    }
    const tx = prepareCadCommand(base, { type: 'tangent', arc: first, seg: line.id });
    const removed = tx.preview && tx.preview.constraints.length < base.constraints.length;
    const ok = publish(page, base, tx);
    select(tool);
    message(!ok ? 'Controlla il vertice comune e i vincoli della parete' :
      removed ? 'Tangenza rimossa' : 'Tangenza applicata');
  }

  function openDiagonal(diagonal, reading) {
    select(tool);
    edit(page, { diagonal, reading, reset() {
      if (page && tool === 'diagonal') select(tool);
    } });
  }

  function diagonalTap() {
    if (pair) return openDiagonal(pair);
    const vertex = hit.vertex;
    if (!vertex) {
      const row = diagonalAt(networkLayout(base, view), origin, radius);
      if (!first && row) return openDiagonal(row);
      return select(tool);
    }
    if (!first) {
      first = vertex.id;
      renderNetwork(page, base, { first });
      return message('Tocca il secondo vertice · Ripeti la coppia per aggiungere una lettura');
    }
    if (first === vertex.id) return select(tool);
    pair = { p1: first, p2: vertex.id };
    renderNetwork(page, base, { pair });
    dock.append(keypad);
    message('Scrivi al centro della diagonale o tocca Tastierino · Verifica per compensare');
  }

  function tap() {
    if (!valid()) return;
    if (tool === 'diagonal') return diagonalTap();
    if (mode === 'curves') return curveTap();
    if (Object.hasOwn(arcMetrics, tool)) {
      if (!hit.arc || (hit.arc.isFillet && tool !== 'radius')) return message('Tocca una parete curva · Per i raccordi usa Raggio');
      select(tool);
      edit(page, { arc: hit.arc, metric: tool });
      return;
    }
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
    const op = hit.arc && !hit.arc.isFillet && ['horizontal', 'vertical'].includes(tool)
      ? { type: 'axis', id: hit.arc.id, direction: tool === 'horizontal' ? 'chordH' : 'chordV' }
      : constraintAction(base, tool, hit, first);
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
    hit = wallHit(base, view, client, pixels, state.cadShowDimensions !== false && tool !== 'convert');
    if (mode !== 'quote') return true;
    const nextScale = resolveRecognitionPhysScale({ scale: 1 / view.screenRadiusToPage(1),
      platform: state.platform, physicalDensityRatio: state.platform?.physicalDensityRatio });
    if (scale !== nextScale) select(tool);
    scale = nextScale;
    lines = wallScene(base, view, 'mm');
    if (tool === 'diagonal') {
      scene = pageDiagonalScene(base, pair, view);
    } else if (Object.hasOwn(arcMetrics, tool)) {
      scene = curveWritingScene(base, arcScene(base, view), tool, view);
    } else if (tool === 'angle') {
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
        hint: text => message(!ink.active && tool !== 'length' && !pair ? tools[tool][1] : text)
      });
    }
    ink.begin(origin, null, tool === 'diagonal' && pair ? scene : null);
    return true;
  }

  function finish(cancel, dragged) {
    if (mode !== 'quote') {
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
