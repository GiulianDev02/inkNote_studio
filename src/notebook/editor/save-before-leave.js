import { openModalOverlay } from '../../shared/ui-components/modal.js';
import { showConfirmDialog } from '../../shared/ui-components/confirm-dialog.js';
import { showToast } from '../../shared/ui-components/toast.js';
import { saveExportFile } from '../../shared/platform/desktop-bridge.js';
import { buildBackupFilename } from '../../shared/persistence/backup/backup-helpers.js';
import { isQuotaExceededError } from '../../shared/persistence/db.js';
import { getCurrentNotebook, syncCurrentState } from '../../shared/persistence/session.js';
import { forceSave, hasPendingSave } from '../../shared/persistence/autosave.js';

function askRecovery(error) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.id = 'saveRecovery';
    overlay.className = 'fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/60 p-4';
    overlay.innerHTML = `
      <div class="w-full max-w-sm rounded-2xl bg-[var(--ink-bg-surface)] text-[var(--ink-text-primary)] p-5 shadow-lg">
        <h3 class="font-semibold">Modifiche non salvate</h3>
        <p class="mt-2 mb-4 text-sm">${isQuotaExceededError(error) ? 'Spazio locale esaurito.' : 'Il salvataggio non è riuscito.'}
          Il quaderno è ancora aperto. Puoi salvare una copia con le ultime modifiche.</p>
        <div class="grid gap-2 text-sm font-medium">
          <button type="button" class="rounded-xl p-3 bg-blue-600 text-white" data-action="retry">Riprova il salvataggio</button>
          <button type="button" class="rounded-xl p-3 bg-[var(--ink-bg-subtle)]" data-action="backup">Esporta una copia di sicurezza</button>
          <button type="button" class="rounded-xl p-3 bg-[var(--ink-bg-subtle)]" data-action="stay">Continua a modificare</button>
          <button type="button" class="rounded-xl p-2 text-rose-600 dark:text-rose-400" data-action="discard">Esci senza salvare…</button>
        </div>
      </div>`;
    const modal = openModalOverlay(overlay, {
      id: 'saveRecovery', ariaLabel: 'Modifiche non salvate',
      onClose: () => resolve('stay')
    });
    overlay.addEventListener('click', event => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      resolve(action);
      modal.close('confirm');
    });
  });
}

async function backupInMemory(notebook) {
  // Do not reload from IndexedDB: it may be unavailable or missing the last edits.
  syncCurrentState();
  const { serializeBackup } = await import('../../shared/persistence/backup-format.js');
  const blob = await serializeBackup([notebook]);
  const result = await saveExportFile(blob, buildBackupFilename(), {
    filterName: 'Backup InkNote Studio', extensions: ['inknote']
  });
  if (!result.cancelled) showToast('Copia esportata. Il quaderno resta aperto.', 'file');
}

async function confirmDiscard() {
  return showConfirmDialog({
    title: 'Uscire senza salvare?',
    message: 'Perderai le modifiche successive all’ultimo salvataggio riuscito.',
    confirmText: 'Esci senza salvare', cancelText: 'Resta nel quaderno',
    danger: true, zIndexClass: 'z-[200]'
  });
}

export async function saveBeforeLeave(notebook, {
  current = getCurrentNotebook, save = forceSave, pending = hasPendingSave,
  ask = askRecovery, backup = backupInMemory, confirm = confirmDiscard
} = {}) {
  while (current() === notebook) {
    try {
      await save();
      if (current() !== notebook) return false;
      // A late post-processing callback can dirty the page during the write.
      if (!pending()) return true;
    } catch (error) {
      if (current() !== notebook) return false;
      const action = await ask(error);
      if (current() !== notebook) return false;
      if (action === 'retry') continue;
      if (action === 'discard') return (await confirm()) && current() === notebook;
      if (action === 'backup') {
        try {
          await backup(notebook);
        } catch {
          showToast('Copia non riuscita. Il quaderno resta aperto.', 'warning');
        }
      }
      return false;
    }
  }
  return false;
}
