import { PAGE_SCALE_FORMAT } from './cad-page-scales.js';
import { INKCAD_VERSION } from '../../notebook/tools/cad/parametric/inkcad.js';

export const CURRENT_NOTEBOOK_FORMAT = PAGE_SCALE_FORMAT;

// Non suggerire un aggiornamento quando il formato è noto, ma il canale
// di scambio non conserva ancora i rilievi (fase 5.2).
export class CompatibilityError extends Error {
  constructor(message, requiresUpdate = true) {
    super(message);
    this.name = 'CompatibilityError';
    this.requiresUpdate = requiresUpdate;
  }
}

export function checkNotebookFormat(nb) {
  if (nb?.formatVersion > CURRENT_NOTEBOOK_FORMAT || nb?.inkCadVersion > INKCAD_VERSION ||
      nb?.inkCad?.version > INKCAD_VERSION) {
    throw new CompatibilityError('Questo quaderno è stato salvato con un formato più recente.');
  }
}

export function hasSurvey(record) {
  return record != null && (Object.hasOwn(record, 'inkCad') || Object.hasOwn(record, 'inkCadVersion'));
}

// La presenza del campo, anche se il valore è nullo o illeggibile, impedisce
// di appiattire per errore una pagina nei soli tratti e testi.
export function checkExchange(nb) {
  checkNotebookFormat(nb);
  let blocked = hasSurvey(nb);
  if (Array.isArray(nb?.pages)) {
    for (const page of nb.pages) {
      checkNotebookFormat(page);
      if (hasSurvey(page)) blocked = true;
    }
  }
  if (blocked) {
    throw new CompatibilityError('Il quaderno contiene un rilievo InkCAD. Per ora puoi conservarlo e duplicarlo in locale, ma non sincronizzarlo, inviarlo o esportarlo in un backup.', false);
  }
}

// Proteggere entrambe le copie per ID, anche se la controparte è assente
// o eliminata. Escludere solo una delle due simulerebbe una cancellazione.
export function protectedSyncIds(local, cloud) {
  const blocked = new Map();
  for (const nb of [...local, ...cloud]) {
    try {
      checkExchange(nb);
    } catch (error) {
      if (!(error instanceof CompatibilityError)) throw error;
      if (!blocked.has(nb.id) || error.requiresUpdate) blocked.set(nb.id, error);
    }
  }
  return blocked;
}

export function checkBackupVersion(version, supported) {
  if (version > supported) throw new CompatibilityError('Il file ricevuto usa un formato di backup più recente.');
  if (version !== 1 && version !== supported) throw new Error('Versione del backup non valida');
}
