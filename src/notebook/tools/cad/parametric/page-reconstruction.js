import { unpackStroke } from '../../../../shared/persistence/serialization.js';
import { prepareCadCommand } from './commands.js';
import { createInkCadDocument } from './inkcad.js';

// La selezione lavora sui campioni logici della pagina. Un cambio di zoom
// non cambia né le soglie né la geometria proposta.
export function sketchSource(page) {
  const sources = new Map();
  for (const stroke of page.strokes) {
    if (!['pen', 'marker', 'pencil'].includes(stroke.tool) || stroke.cadGeometry ||
        stroke.cadDimOffset != null || !stroke.points?.length) continue;
    sources.set(stroke, stroke.points);
  }
  return { sources, previous: page.inkCad, ink: [...sources.values()] };
}

function sampleAt(raw, index) {
  const i = Math.floor(index), a = raw[i], b = raw[i + 1];
  if (!b || index === i) return { ...a };
  const t = index - i;
  return { ...(t < 0.5 ? a : b), x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

function fragment(stroke, { raw, from, to }) {
  const points = [sampleAt(raw, from)];
  for (let i = Math.floor(from) + 1; i < to; i++) points.push({ ...raw[i] });
  points.push(sampleAt(raw, to));
  // Non trasferire al frammento le cache o il buffer del tratto intero.
  return unpackStroke({ ...stroke, isShape: false, packed: undefined, points });
}

function metricProposal(proposal, space) {
  const points = new Map(proposal.points.map(p => [p, space.pageToModel(p)]));
  const edge = e => ({ a: points.get(e.a), b: points.get(e.b) });
  const lines = new Map(proposal.lines.map(l => [l, edge(l)]));
  return {
    points: [...points.values()],
    lines: [...lines.values()],
    arcs: proposal.arcs.map(a => ({ ...edge(a), height: a.height * space.mmPerPagePx })),
    links: proposal.links.map(({ p, host }) => ({ p: points.get(p), host: lines.get(host) }))
  };
}

// Una sola transazione per geometria e inchiostro residuo. Mai sovrascrivere
// una pagina cambiata durante l'anteprima o perdere un frammento non valido.
export function prepareReconstruction(page, source, proposal, remainder, space) {
  if (page.inkCad !== source.previous) return null;
  const keep = new Set(remainder);
  const fragments = new Map();
  for (const piece of proposal.fragments) {
    if (!fragments.has(piece.raw)) fragments.set(piece.raw, []);
    fragments.get(piece.raw).push(piece);
  }
  const strokes = [];
  let found = 0;
  for (const stroke of page.strokes) {
    const raw = source.sources.get(stroke);
    if (raw) {
      if (stroke.points !== raw) return null;
      found++;
    }
    if (!raw || keep.has(raw)) strokes.push(stroke);
    else for (const piece of fragments.get(raw) || []) {
      const part = fragment(stroke, piece);
      if (!part) return null;
      strokes.push(part);
    }
  }
  if (found !== source.sources.size) return null;
  const base = source.previous ?? createInkCadDocument();
  const tx = prepareCadCommand(base, { type: 'reconstruct', proposal: metricProposal(proposal, space) });
  return tx.result.converged ? { base, tx, strokes } : null;
}
