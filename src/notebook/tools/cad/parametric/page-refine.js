import { openModalOverlay } from '../../../../shared/ui-components/modal.js';
import { showToast } from '../../../../shared/ui-components/toast.js';
import { prepareCadCommand } from './commands.js';
import { commands, manualTap, refinementScale } from './refine-manual.js';
import { touchesMeasures } from './refine.js';
import { getPoint } from './model.js';
import { renderPageWalls } from './page-wall-layer.js';

export function moveMarker(view, doc, id, snap) {
  const color = !snap ? '#d97706' : snap.invalid ? '#dc2626' : snap.type === 'join' ? '#059669' : '#0284c7';
  return { point: snap?.point ?? getPoint(doc, id), radius: view.screenRadiusToPage(12), color };
}

// L'anteprima non entra nel modello. Escape, Indietro, revoca e cambio pagina
// devono scartare anche lo spostamento, non soltanto l'eventuale collegamento.
function review(page, base, tx, clientY, apply) {
  const { snap } = tx;
  const dialog = document.createElement('dialog');
  dialog.className = 'inkcad-prompt inkcad-review';
  dialog.classList.toggle('above', clientY > window.innerHeight / 2);
  dialog.innerHTML = `<strong></strong><p></p><div>
    <button type="button" data-cancel>Annulla</button>
    ${snap ? '<button type="button" data-move>Solo sposta</button>' : ''}
    <button type="button" data-accept>${snap ? 'Unisci' : 'Applica'}</button>
  </div>`;
  const title = !snap ? 'Confermi la modifica?' : snap.invalid ? 'Aggancio non compatibile'
    : snap.type === 'join' ? 'Unire i due vertici?' : 'Creare una giunzione a T?';
  dialog.querySelector('strong').textContent = title;
  dialog.querySelector('p').textContent = snap?.invalid ? 'Puoi spostare il vertice senza collegarlo.'
    : !snap || snap.measured || touchesMeasures(base, tx.preview)
      ? 'La modifica interessa pareti quotate o vincolate. Le misure saranno conservate.'
      : 'Con Solo sposta le pareti restano indipendenti.';
  const accept = dialog.querySelector('[data-accept]');
  accept.disabled = !!snap?.invalid;
  const modal = openModalOverlay(dialog, {
    id: 'inkCadReview', ariaLabel: title, initialFocus: dialog.querySelector('[data-cancel]'),
    onOpen: () => dialog.showModal(),
    onClose: (reason) => {
      dialog.close();
      if ((reason === 'accept' || reason === 'move') && page.inkCad === base) {
        apply(reason === 'accept' && !!snap);
      } else {
        tx.cancel();
        renderPageWalls(page);
      }
    }
  });
  dialog.querySelector('[data-cancel]').onclick = () => modal.close();
  if (snap) dialog.querySelector('[data-move]').onclick = () => modal.close('move');
  accept.onclick = () => modal.close('accept');
  return modal;
}

export function createPageRefinement(hint, publish, setMode) {
  const dock = document.createElement('div');
  dock.className = 'inkcad-survey inkcad-refine';
  dock.hidden = true;
  dock.setAttribute('role', 'toolbar');
  dock.setAttribute('aria-label', 'Rifinitura manuale');
  document.getElementById('viewport').after(dock);
  let mode = 'join', selected = null, page = null, modal = null, preferred = null;
  for (const [key, [label, help]] of Object.entries(commands)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.refine = key;
    button.textContent = label;
    button.title = help;
    button.onclick = () => reset(key);
    dock.append(button);
  }
  const automatic = document.createElement('button');
  automatic.type = 'button';
  automatic.textContent = 'Automatico';
  automatic.dataset.role = 'automatic';
  automatic.onclick = () => { if (page?.inkCad) setMode('auto'); };
  dock.append(automatic);

  function reset(next = mode) {
    modal?.close();
    modal = null;
    if (page && (selected || preferred)) renderPageWalls(page);
    selected = preferred = null;
    mode = next;
    if (dock.hidden) return;
    automatic.disabled = !page?.inkCad;
    for (const b of dock.querySelectorAll('[data-refine]')) b.setAttribute('aria-pressed', String(mode === b.dataset.refine));
    hint.textContent = page?.inkCad ? commands[mode][1] : 'Prima ricostruisci uno schizzo o disegna una linea';
  }

  function open(target) {
    reset();
    page = target;
    dock.hidden = false;
    reset('join');
  }

  function close() {
    dock.hidden = true;
    reset();
    page = null;
  }

  function tap(target, view, client, radius) {
    if (page !== target) open(target);
    const base = target.inkCad;
    if (!base) return reset();
    const result = manualTap(base, mode, selected, view.screenToModel(client), refinementScale(view, radius));
    selected = result.selected ?? null;
    if (!result.op) {
      hint.textContent = result.hint;
      const p = selected && mode !== 'corner' && getPoint(base, selected);
      renderPageWalls(target, base, null, selected, p
        ? { point: p, radius: view.screenRadiusToPage(radius), color: '#0284c7' } : null);
      return;
    }
    const tx = prepareCadCommand(base, { type: 'refine', edit: result.op });
    if (!tx.preview) {
      renderPageWalls(target);
      hint.textContent = mode === 'trim' ? 'Taglio non valido: tocca oltre l’incrocio e controlla le quote.'
        : 'Modifica non compatibile. Controlla i collegamenti e le quote.';
      return;
    }
    function apply() {
      if (!publish(target, base, tx)) {
        renderPageWalls(target);
        hint.textContent = 'Modifica non applicata. Controlla la geometria.';
        return;
      }
      if (result.op.type === 'separate') {
        // Il ramo staccato rimane sovrapposto: dargli precedenza nel prossimo trascinamento.
        const id = target.inkCad.points.length > base.points.length
          ? target.inkCad.points.at(-1).id : result.op.a;
        setMode('move');
        page = target;
        preferred = id;
        renderPageWalls(target, target.inkCad, null, null, moveMarker(view, target.inkCad, id));
        showToast('Ramo separato. Trascina il vertice evidenziato.', 'info');
      } else {
        reset();
        if (target.inkCad) hint.textContent = 'Modifica applicata · ' + commands[mode][1];
      }
    }
    if (touchesMeasures(base, tx.preview)) {
      renderPageWalls(target, tx.preview);
      hint.textContent = commands[mode][1];
      modal = review(target, base, tx, client.y, apply);
    } else apply();
  }

  return {
    open, close, reset, tap,
    get page() { return page; },
    get preferred() { return preferred; },
    get selected() { return selected; },
    chooseSnap(target, base, tx, view) {
      page = target;
      const marker = moveMarker(view, tx.preview, tx.snap.a, tx.snap);
      renderPageWalls(target, tx.preview, null, null, marker);
      modal = review(target, base, tx, view.modelToScreen(marker.point).y, join => {
        if (!publish(target, base, tx, { join })) {
          renderPageWalls(target);
          showToast('Spostamento non compatibile con le quote.', 'warning');
        }
      });
    },
    dispose() { close(); dock.remove(); }
  };
}
