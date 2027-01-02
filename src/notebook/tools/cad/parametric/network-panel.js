import { adjustNetwork, networkReadings, networkStats } from './network.js';
import { closedRooms } from './rooms.js';
import { displayLength } from './measurements.js';

export const networkMarkup = `
  <section class="cp-network" data-role="network" aria-label="Verifica rilievo" hidden>
    <div class="cp-ed-head">
      <strong>Verifica rilievo</strong>
      <button type="button" class="cp-ed-chip" data-role="swapPanel">Sposta pannello</button>
      <button type="button" class="cp-ed-close" data-role="exitNetwork" aria-label="Chiudi verifica">×</button>
    </div>
    <div class="cp-network-summary" data-role="networkState" role="status"></div>
    <div data-role="roomStats"></div>
    <div class="cp-network-actions">
      <button type="button" class="cp-ed-chip" data-role="lockWalls">Fissa lati</button>
      <button type="button" class="cp-ed-chip" data-role="fitWalls">Compensa anche i lati</button>
    </div>
    <div class="cp-network-grid">
      <table>
        <thead><tr><th>Quota</th><th data-role="observedTitle">Rilevata</th><th data-role="actualTitle">Calcolo</th><th>Δ mm</th><th>Uso / peso</th></tr></thead>
        <tbody data-role="readings"></tbody>
      </table>
    </div>
    <div class="cp-network-key">Δ = calcolata − rilevata. Peso maggiore = più fiducia. «Controllo» non sposta i vertici.</div>
    <div class="cp-network-result" data-role="residuals" role="status"></div>
    <div class="cp-network-actions">
      <button type="button" class="cp-ed-chip" data-role="compare">Anteprima</button>
      <button type="button" class="cp-ed-chip active" data-role="applyFit" disabled>Applica compensazione</button>
    </div>
  </section>`;

const number = (v, digits = 2) => v.toLocaleString('it-IT', { useGrouping: false, maximumFractionDigits: digits });
const signed = v => (v >= 0.005 ? '+' : '') + number(Math.abs(v) < 0.005 ? 0 : v);
const modes = [[0, 'Fissa'], [0.25, '× 0,25'], [1, '× 1'], [4, '× 4'], [-1, 'Controllo']];

export function createNetworkPanel({ q, getSketch, unit, scale, render, exit, apply }) {
  const panel = q('network');
  const choices = new Map();
  let proposal = null, stats = null, selected = null;
  const length = v => number(displayLength(v, unit(), scale()), { mm: 2, cm: 3, m: 5 }[unit()]);

  function refresh(message = '') {
    if (panel.hidden) return;
    const sketch = proposal?.draft ?? getSketch();
    const readings = networkReadings(sketch);
    stats = proposal || networkStats(sketch);
    const missing = stats?.missing;
    const state = q('networkState');
    state.textContent = !sketch.points.length ? 'Disegna prima le pareti.'
      : !stats ? 'Forma non verificabile. Controlla la geometria e i vincoli.'
      : (proposal ? 'Anteprima · ' : 'Attuale · ') + (missing
        ? 'Forma indeterminata · ' + missing + (missing === 1 ? ' grado libero' : ' gradi liberi') + ' nei gruppi in arancio.'
        : 'Forma determinata localmente');
    state.classList.toggle('warn', !stats || !!missing);
    const rooms = closedRooms(sketch);
    q('roomStats').textContent = rooms.map((room, i) =>
      'Vano ' + (i + 1) + ' · ' + number(room.area * (scale() / 1000) ** 2, 4) + ' m² · Perimetro ' +
      number(room.perimeter * scale() / 1000, 4) + ' m').join('  /  ') || 'Nessun vano chiuso';
    q('observedTitle').textContent = 'Rilevata (' + unit() + ')';
    q('actualTitle').textContent = proposal ? 'Compensata' : 'Calcolata';
    const body = q('readings');
    body.replaceChildren();
    for (const row of readings) {
      const tr = body.insertRow();
      const id = row.id;
      const weight = choices.get(id)?.weight ?? row.weight;
      const delta = row.residual * scale();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-ed-chip';
      btn.textContent = row.name + (row.pending ? '…' : '');
      btn.setAttribute('aria-label', row.name);
      btn.setAttribute('aria-pressed', String(id === selected));
      btn.onclick = () => { selected = selected === id ? null : id; refresh(); render(); };
      tr.insertCell().append(btn);
      tr.insertCell().textContent = length(row.observed);
      tr.insertCell().textContent = length(row.actual);
      const cell = tr.insertCell();
      cell.textContent = signed(delta);
      if (Math.abs(delta) >= 0.005) cell.className = weight === -1 ? 'control' : 'warn';
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Uso ' + row.name);
      for (const [value, name] of modes) {
        if (value === -1 && row.type !== 'diagonal') continue;
        select.add(new window.Option(name, String(value), false, value === weight));
      }
      select.onchange = () => {
        choices.set(id, { weight: Number(select.value) });
        resetPreview();
      };
      tr.insertCell().append(select);
    }
    const sides = readings.some(r => r.type !== 'diagonal');
    q('lockWalls').disabled = q('fitWalls').disabled = !sides;
    q('compare').disabled = !readings.length;
    q('compare').textContent = proposal ? 'Torna all’originale' : 'Anteprima';
    q('applyFit').disabled = !proposal || (!stats.count && !choices.size);
    const result = q('residuals');
    result.classList.toggle('warn', !!message);
    if (message) result.textContent = message;
    else if (!readings.length) result.textContent = 'Quota i lati o aggiungi una diagonale tra due vertici.';
    else if (!proposal && (choices.size || readings.some(r => r.pending) || !stats?.count))
      result.textContent = 'L = lato · C = corda · D = diagonale · … = in attesa. Tocca la sigla per localizzarla.';
    else if (!stats.count) result.textContent = 'Nessuna misura da compensare: solo quote fisse e controlli.';
    else result.textContent = 'Scarto RMS pesato ' + number(stats.rms * scale()) + ' mm · Max assoluto ' +
      number(stats.max * scale()) + ' mm · Misure sovrabbondanti: ' + stats.redundancy +
      (stats.redundancy ? '' : '. Senza sovrabbondanza gli scarti non verificano il rilievo.');
  }

  function resetPreview() {
    proposal = null;
    refresh();
    render();
  }

  function setSides(weight) {
    for (const row of networkReadings(getSketch())) {
      if (row.type !== 'diagonal') choices.set(row.id, { weight });
    }
    resetPreview();
  }

  q('lockWalls').onclick = () => setSides(0);
  q('fitWalls').onclick = () => setSides(1);
  q('exitNetwork').onclick = exit;
  q('swapPanel').onclick = () => panel.classList.toggle('cp-left');
  q('compare').onclick = () => {
    if (proposal) { resetPreview(); return; }
    proposal = adjustNetwork(getSketch(), choices);
    refresh(proposal ? '' : 'Nessuna soluzione stabile. Controlla unità, quote fisse e vincoli. Disegno invariato.');
    render();
  };
  q('applyFit').onclick = () => { if (proposal) apply(proposal.draft); };

  return {
    activate(enabled) {
      panel.hidden = !enabled;
      choices.clear();
      proposal = stats = selected = null;
      if (enabled) refresh();
    },
    refresh,
    get preview() { return proposal?.draft; },
    get selected() { return selected; },
    get flexible() { return stats?.flexible; }
  };
}
