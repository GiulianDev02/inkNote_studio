import { openModalOverlay } from '../shared/ui-components/modal.js';

export function chooseGuestData({ accountLabel, libraryLabel, profile, signal }) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm';
    overlay.innerHTML = `
      <section class="w-full max-w-sm max-h-full overflow-y-auto overscroll-contain rounded-2xl shadow-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-5 space-y-3" style="touch-action:pan-y">
        <h3 class="font-bold">Dati locali trovati</h3>
        <p class="text-sm break-words">Scegli cosa spostare dal profilo ospite all’account <strong data-account></strong> su questo dispositivo.</p>
        <div data-options class="space-y-2"></div>
        <p class="text-xs text-slate-600 dark:text-slate-300">I dati non selezionati restano disponibili dopo il logout. Nessun caricamento nel cloud.</p>
        <div data-warning hidden class="text-sm rounded-xl p-3 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <label class="flex items-start gap-2 cursor-pointer">
            <input type="checkbox" class="mt-1 shrink-0" data-claim="replace">
            <span data-warning-text></span>
          </label>
        </div>
        <div class="flex justify-end gap-2 text-xs font-semibold">
          <button type="button" class="py-2.5 px-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" data-cancel>Lascia senza account</button>
          <button type="button" class="py-2.5 px-3 rounded-xl bg-indigo-600 text-white cursor-pointer disabled:opacity-50" data-apply>Associa selezionati</button>
        </div>
      </section>`;
    const el = key => overlay.querySelector('[data-' + key + ']');
    el('account').textContent = accountLabel;
    const add = (key, title, hint, checked) => {
      const row = document.createElement('label');
      row.className = 'flex items-start gap-2.5 p-3 rounded-xl bg-slate-100 dark:bg-slate-800 cursor-pointer';
      row.innerHTML = `<input type="checkbox" class="mt-1 shrink-0 accent-indigo-600">
        <span><strong class="block text-sm"></strong><small class="block mt-1 text-xs text-slate-600 dark:text-slate-300"></small></span>`;
      row.querySelector('strong').textContent = title;
      row.querySelector('small').textContent = hint;
      const input = row.querySelector('input');
      input.dataset.claim = key;
      input.checked = checked;
      el('options').append(row);
    };
    if (libraryLabel) add('library', 'Quaderni e raccolte', libraryLabel, true);
    if (profile?.settings) add('preferences', 'Impostazioni e calibrazione', 'Preferenze, pressione e filtri. Il tema resta comune sul dispositivo.', true);
    if (profile?.symbolCount) add('handwriting', 'Campioni di grafia personale',
      (profile.symbolCount === 1 ? '1 simbolo' : profile.symbolCount + ' simboli') + ' · I campioni restano solo su questo dispositivo.', false);

    const selected = key => !!overlay.querySelector('[data-claim="' + key + '"]')?.checked;
    const replacement = el('warning').querySelector('input');
    const update = () => {
      const conflicts = [];
      if (selected('preferences') && profile.settingsConflict) conflicts.push('le impostazioni già salvate');
      if (selected('handwriting') && profile.overlaps) {
        conflicts.push(profile.overlaps === 1 ? 'i campioni del simbolo in comune' : 'i campioni dei ' + profile.overlaps + ' simboli in comune');
      }
      el('warning').hidden = !conflicts.length;
      el('warning-text').textContent = 'Confermo di sostituire ' + conflicts.join(' e ') + ' nel profilo locale dell’account.';
      el('apply').disabled = !(selected('library') || selected('preferences') || selected('handwriting')) ||
        (conflicts.length > 0 && !replacement.checked);
    };
    el('options').onchange = () => { replacement.checked = false; update(); };
    replacement.onchange = update;
    update();

    let result = null;
    const abort = () => ctrl.close('account-change');
    const ctrl = openModalOverlay(overlay, {
      id: 'guestClaim', ariaLabel: 'Dati locali trovati', initialFocus: '[data-cancel]',
      onClose: () => { signal.removeEventListener('abort', abort); resolve(result); }
    });
    signal.addEventListener('abort', abort, { once: true });
    el('cancel').onclick = () => ctrl.close('cancel');
    el('apply').onclick = () => {
      result = {
        library: selected('library'), preferences: selected('preferences'),
        handwriting: selected('handwriting'), replace: selected('replace')
      };
      ctrl.close('confirm');
    };
  });
}
