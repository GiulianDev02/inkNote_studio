import { openModalOverlay, isModalOpen } from './modal.js';
import { isTauriRuntime, openExternalUrl } from '../platform/desktop-bridge.js';
import { CompatibilityError } from '../persistence/compatibility.js';
import { hasPendingSave } from '../persistence/autosave.js';

async function reloadWebApp() {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) {
    // Il worker di InkNote si attiva automaticamente. Non ricaricare il
    // vecchio HTML mentre il nuovo precache è ancora in preparazione.
    if (!registration.installing && !registration.waiting) await registration.update();
    const worker = registration.installing || registration.waiting;
    if (worker) await new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timeout);
        worker.removeEventListener('statechange', check);
        if (worker.state === 'activated') resolve();
        else reject(new Error('Aggiornamento non completato'));
      };
      const check = () => {
        if (worker.state === 'activated' || worker.state === 'redundant') finish();
      };
      const timeout = setTimeout(finish, 15000);
      worker.addEventListener('statechange', check);
      check();
    });
  }
  if (hasPendingSave()) throw new Error('pending');
  window.location.reload();
}

// Restituisce false per gli errori normali: non mascherare file danneggiati,
// problemi di rete o di spazio con una richiesta di aggiornamento.
export function showCompatibilityDialog(error, { library = false, closeLabel = 'Chiudi' } = {}) {
  if (!(error instanceof CompatibilityError)) return false;
  const id = library ? 'libraryCompatibility' : 'notebookCompatibility';
  if (isModalOpen(id) || isModalOpen('libraryCompatibility')) return true;

  const releases = 'https://github.com/' + import.meta.env.VITE_RELEASE_REPOSITORY + '/releases/latest';
  const desktop = isTauriRuntime();
  const download = desktop || location.protocol === 'file:';
  const title = error.requiresUpdate ? 'Aggiornamento necessario' : 'Operazione non disponibile';
  const dialog = document.createElement('dialog');
  dialog.className = 'm-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-6 shadow-2xl backdrop:bg-slate-950/60 break-words';
  dialog.setAttribute('aria-describedby', id + 'Message');
  dialog.innerHTML = `
    <h2 class="text-lg font-bold mb-2">${title}</h2>
    <p class="text-sm leading-relaxed text-slate-600 dark:text-slate-300"></p>
    <p role="status" class="mt-2 text-sm text-amber-700 dark:text-amber-300"></p>
    <div class="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" class="rounded-xl px-4 py-2.5 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"></button>
      <button type="button" class="rounded-xl px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60"></button>
    </div>`;
  const message = dialog.querySelector('p');
  message.id = id + 'Message';
  message.textContent = error.message + (error.requiresUpdate
    ? ' Aggiorna InkNote per continuare. Non cancellare i dati locali.' : '');
  const status = dialog.querySelector('[role=status]');
  const [close, action] = dialog.querySelectorAll('button');
  close.hidden = library;
  close.textContent = error.requiresUpdate ? closeLabel : 'Ho capito';
  action.hidden = !error.requiresUpdate;
  action.textContent = download ? 'Apri pagina di download' : 'Aggiorna e ricarica';
  const controller = openModalOverlay(dialog, {
    id, ariaLabel: title, closeOnBackdrop: false, canClose: () => !library && !action.disabled,
    onOpen: () => dialog.showModal(),
    onClose: () => dialog.close()
  });
  dialog.addEventListener('cancel', event => event.preventDefault());
  close.onclick = () => controller.close();
  action.onclick = async () => {
    action.disabled = true;
    close.disabled = true;
    status.textContent = '';
    try {
      if (desktop) await openExternalUrl(releases);
      else if (download) window.open(releases, '_blank', 'noopener,noreferrer');
      else {
        status.textContent = 'Verifica aggiornamenti…';
        await reloadWebApp();
      }
    } catch {
      status.textContent = download ? 'Apri nel browser: ' + releases
        : hasPendingSave() ? 'Salva le modifiche al quaderno prima di ricaricare.'
          : 'Aggiornamento non riuscito. Verifica la connessione e riprova.';
    } finally {
      action.disabled = false;
      close.disabled = false;
    }
  };
  return true;
}
