import { escapeHtml } from '../../core/helpers.js';
import { settingsCloud } from './settings-cloud.js';
import { deviceName, platformLabel } from './settings-profiles.js';
import { localDevice, currentPreferences, applyPreferences, associateDevice, hasSettingsBackup } from './settings-local.js';

const muted = 'text-xs text-slate-500 dark:text-slate-400';
const field = 'w-full min-w-0 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-2 text-sm';
const card = 'space-y-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3';
const button = 'rounded-lg px-3 py-2 text-xs font-semibold cursor-pointer disabled:opacity-50';
const neutral = button + ' bg-slate-100 dark:bg-slate-800';
const primary = button + ' bg-indigo-600 text-white';
const danger = button + ' text-red-600 dark:text-red-400';
const stamp = row => row
  ? 'v' + escapeHtml(row.version) + ' · ' + new Date(row.updatedAt.toMillis()).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })
  : 'Nessuna copia cloud';

function explain(error) {
  if (error?.code === 'permission-denied') return 'Accesso negato. Verifica account e regole Firestore per le impostazioni.';
  if (error?.code === 'unavailable' || error?.code === 'failed-precondition') return 'Cloud non disponibile. Controlla la connessione e riprova.';
  if (error?.name === 'QuotaExceededError') return 'Spazio locale insufficiente per salvare le impostazioni.';
  if (error?.code) return 'Operazione non riuscita. Controlla la connessione e riprova.';
  return error?.message || 'Impossibile completare l’operazione.';
}

// A second view of the existing sync modal. Notebook actions are never
// available while the user is choosing which preferences to transfer.
export function openSettingsPanel(root, uid, onBack, makeCloud = settingsCloud) {
  let open = true;
  let busy = false;
  let profiles = null;
  let device;
  let selectedId;
  let general = true;
  let hardware = true;
  let pending = null;
  let notice = '';
  let failed = false;
  const cloud = makeCloud(uid, () => open && root.isConnected);
  const el = key => root.querySelector('[data-profile="' + key + '"]');
  const remote = () => profiles?.get(selectedId);

  function render() {
    if (!open) return;
    const source = remote();
    const isCurrent = selectedId === device?.id;
    const common = profiles?.get('general');
    const deviceOptions = profiles ? [...profiles.values()].filter(p => p.id !== 'general' && p.id !== device.id) : [];
    const label = isCurrent ? device?.name : source?.name;
    const canRollback = !!device && hasSettingsBackup();
    const option = (id, name) => `<option value="${id}" ${selectedId === id ? 'selected' : ''}>${escapeHtml(name)}</option>`;
    root.innerHTML = `
      <div class="overflow-y-auto overscroll-contain custom-scrollbar p-4 space-y-3 text-sm text-slate-900 dark:text-slate-100" style="touch-action:pan-y">
        <div class="flex items-center justify-between flex-wrap gap-1">
          <h3 class="font-semibold">Sincronizza impostazioni</h3>
          <button type="button" class="${neutral}" data-profile="refresh" ${busy ? 'disabled' : ''}>Aggiorna elenco</button>
        </div>
        <div role="status" aria-live="polite" class="text-xs break-words ${failed ? 'text-red-600 dark:text-red-400' : 'text-indigo-600 dark:text-indigo-300'}">${escapeHtml(notice)}</div>
        ${pending ? `
          <div class="${card}" role="group" aria-label="Conferma operazione">
            <p class="break-words">${escapeHtml(pending.prompt)}</p>
            <div class="flex gap-2">
              <button type="button" data-profile="cancel" class="${neutral}">Annulla</button>
              <button type="button" data-profile="confirm" class="${primary}">Conferma</button>
            </div>
          </div>` : ''}
        ${profiles ? `
        <fieldset ${busy || pending ? 'disabled' : ''} class="min-w-0 space-y-3">
          <div class="${card}">
            <label class="flex items-start gap-2">
              <input type="checkbox" class="mt-1" data-profile="general" ${general ? 'checked' : ''}>
              <span><strong>Preferenze generali</strong><br>
                <span class="${muted}">Aspetto, libreria, ordine strumenti, formato e font dei simboli.<br>${stamp(common)}</span>
              </span>
            </label>
            <label class="flex items-start gap-2">
              <input type="checkbox" class="mt-1" data-profile="hardware" ${hardware ? 'checked' : ''}>
              <span class="min-w-0 break-words"><strong>Configurazione dispositivo</strong><br>
                <span class="${muted}">Pressione, input, filtri e opzioni sviluppatore.<br>Questo dispositivo · ${escapeHtml(device.name)}</span>
              </span>
            </label>
            <p class="${muted}">I campioni di grafia, le registrazioni e l’ispezione attiva restano esclusi.</p>
            <button type="button" class="${primary} w-full" data-profile="upload" ${!general && !hardware ? 'disabled' : ''}>Carica nel cloud</button>
          </div>
          <div class="${card}">
            <label class="block font-semibold" for="settings-profile-source">I miei dispositivi</label>
            <select id="settings-profile-source" data-profile="source" class="${field}">
              ${option(device.id, device.name + ' · Questo dispositivo')}
              ${deviceOptions.map(p => option(p.id, p.name + ' · ' + platformLabel(p.os))).join('')}
            </select>
            <p class="${muted}">${stamp(source)}</p>
            ${!isCurrent ? '<p class="' + muted + '">Il ripristino copia le opzioni compatibili. Il caricamento usa sempre il dispositivo corrente.</p>' : ''}
            <button type="button" class="${primary} w-full" data-profile="restore"
              ${(!general && !hardware) || (general && !common) || (hardware && !source) ? 'disabled' : ''}>Ripristina dal cloud</button>
            ${(hardware && !source) || (general && !common) ? '<p class="' + muted + '">Per ripristinare, seleziona solo le categorie con una copia disponibile.</p>' : ''}
            <label for="profile-device-name" class="block text-xs font-semibold">Nome del dispositivo selezionato</label>
            <div class="flex gap-2">
              <input class="${field}" type="text" maxlength="48" id="profile-device-name" data-profile="name" value="${escapeHtml(label)}">
              <button type="button" data-profile="rename" class="${neutral}">Rinomina</button>
            </div>
            ${!isCurrent && source.os === device.os ? `<button type="button" class="${neutral}" data-profile="associate">Riassocia dopo reinstallazione</button>` : ''}
            ${source ? `<button type="button" class="${danger}" data-profile="remove">Elimina profilo cloud</button>` : ''}
          </div>
          ${common ? `<button type="button" class="${danger}" data-profile="remove-general">Elimina preferenze generali dal cloud</button>` : ''}
        </fieldset>` : ''}
        ${canRollback && !pending ? `<button type="button" data-profile="undo" class="${neutral}" ${busy ? 'disabled' : ''}>Annulla ultimo ripristino</button>` : ''}
      </div>
      <div class="shrink-0 p-3 border-t border-slate-200 dark:border-slate-800">
        <button type="button" class="${neutral}" data-profile="back">← Torna ai quaderni</button>
      </div>`;

    const click = (key, fn) => el(key)?.addEventListener('click', fn);
    click('back', onBack);
    click('refresh', () => void run(load));
    click('cancel', () => { pending = null; render(); });
    click('confirm', () => void run(pending.action));
    click('undo', () => ask('Ripristinare le impostazioni locali precedenti? Le modifiche successive nelle stesse categorie verranno sostituite.', () => {
      applyPreferences(null, true);
      return 'Ripristino annullato.';
    }));
    if (!profiles) return;
    el('general').onchange = e => { general = e.target.checked; render(); };
    el('hardware').onchange = e => { hardware = e.target.checked; render(); };
    el('source').onchange = e => { selectedId = e.target.value; render(); };
    const groups = [general && 'preferenze generali', hardware && 'configurazione dispositivo'].filter(Boolean).join(' e ');
    click('upload', () => ask('Caricare ' + groups + ' da «' + device.name + '»? Le copie cloud selezionate verranno sostituite.', async () => {
      const current = currentPreferences();
      const writes = [];
      if (general) writes.push({ action: 'upload', id: 'general', values: current.general });
      if (hardware) writes.push({ action: 'upload', ...device, values: current.device });
      await cloud.commit(profiles, writes);
      selectedId = device.id;
      return load('Caricamento completato.');
    }));
    click('restore', () => ask('Sostituire ' + groups + ' su questo dispositivo?' +
      (hardware ? ' Profilo «' + label + '». La curva di pressione può richiedere una nuova calibrazione.' : '') +
      ' Verrà conservata una copia locale per annullare.', async () => {
      const reads = [];
      const selection = {};
      if (general) { reads.push({ id: 'general', action: 'check' }); selection.general = common.values; }
      if (hardware) { reads.push({ id: selectedId, action: 'check' }); selection.device = source.values; }
      await cloud.commit(profiles, reads);
      cloud.check();
      const count = applyPreferences(selection);
      return 'Ripristino completato.' + (count ? ' Opzioni incompatibili ignorate: ' + count + '.' : '');
    }));
    click('rename', () => {
      const value = el('name').value;
      void run(async () => {
        const name = deviceName(value);
        if (source) await cloud.commit(profiles, [{ id: selectedId, action: 'rename', name }]);
        cloud.check();
        if (isCurrent) device = associateDevice({ ...device, name });
        return source ? load('Nome aggiornato.') : 'Nome salvato su questo dispositivo.';
      });
    });
    click('associate', () => ask('Usare «' + label + '» come profilo di questo dispositivo? I prossimi caricamenti aggiorneranno quel profilo. Le impostazioni locali restano invariate.', async () => {
      await cloud.commit(profiles, [{ action: 'check', id: selectedId }]);
      cloud.check();
      device = associateDevice(source);
      return 'Dispositivo riassociato. Usa Ripristina per applicare le impostazioni.';
    }));
    const remove = (id, name) => ask('Eliminare dal cloud «' + name + '»? Le impostazioni locali restano invariate.', async () => {
      await cloud.commit(profiles, [{ id, action: 'remove' }]);
      selectedId = device.id;
      return load('Copia cloud eliminata.');
    });
    click('remove', () => remove(selectedId, label));
    click('remove-general', () => remove('general', 'Preferenze generali'));
  }

  function ask(prompt, action) {
    pending = { prompt, action };
    notice = '';
    render();
    el('cancel').focus();
  }

  async function load(message = '') {
    profiles = null;
    device = localDevice();
    let next;
    try {
      next = await cloud.list();
    } catch (error) {
      if (!message) throw error;
      return message + ' Elenco non aggiornato. Riprova con Aggiorna elenco.';
    }
    cloud.check();
    const saved = next.get(device.id);
    if (saved && saved.name !== device.name) device = associateDevice({ ...device, name: saved.name });
    if (!next.has(selectedId)) selectedId = device.id;
    profiles = next;
    return message;
  }

  async function run(action) {
    if (busy || !open) return;
    busy = true;
    pending = null;
    failed = false;
    notice = 'Operazione in corso…';
    render();
    try {
      cloud.check();
      notice = await action();
    } catch (error) {
      failed = true;
      notice = explain(error);
    } finally {
      busy = false;
      render();
    }
  }

  void run(load);
  return () => { open = false; };
}
