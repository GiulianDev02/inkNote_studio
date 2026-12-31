import { createInkCadDocument } from './inkcad.js';
import { getPoint, segmentLength } from './model.js';
import { canCalibrate } from './measurements.js';
import { rescaleControls } from './network.js';

// Riceve SOLO lo schizzo selezionato, nelle coordinate logiche del foglio.
// La prima distanza (parete, corda o diagonale) fissa la proporzione senza
// cambiare la scala della pagina. Il primo estremo resta dov'è sul foglio.
export function previewSketchCalibration(sketch, space, { p1, p2, lengthMm }) {
  if (sketch.kind === 'inkcad' || sketch.lengthUnit != null || !canCalibrate(sketch) ||
      !Number.isFinite(lengthMm) || lengthMm <= 0) return null;
  const span = segmentLength(sketch, { p1, p2 });
  if (!Number.isFinite(span) || span <= 1e-6) return null;
  const mmPerUnit = lengthMm / span;
  if (!Number.isFinite(mmPerUnit) || mmPerUnit <= 0) return null;
  const anchor = getPoint(sketch, p1);
  const fixed = space.pageToModel(anchor);
  const draft = createInkCadDocument(sketch, { mmPerUnit });
  const dx = fixed.x - anchor.x * mmPerUnit, dy = fixed.y - anchor.y * mmPerUnit;
  for (const point of draft.points) {
    point.x += dx;
    point.y += dy;
  }
  // Le diagonali di solo controllo sono già letture fisiche alla scala del foglio.
  rescaleControls(draft, space.mmPerPagePx, mmPerUnit);
  return draft;
}
