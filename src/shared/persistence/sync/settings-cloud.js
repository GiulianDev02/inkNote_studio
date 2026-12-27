import { collection, doc, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { auth, db, isFirestoreReady } from '../../auth/firebase.js';
import { authState } from '../../core/state.js';
import { profileOwner } from '../../core/profile-scope.js';
import { RELEASE_INFO } from '../../release/release-info.js';
import { deviceName, readProfileValues, validDeviceId } from './settings-profiles.js';

// The collection is separate from both the public user document and notebook sync.
// Never use cached reads or offline queued writes for an explicit overwrite.
export function settingsCloud(uid, isOpen) {
  function check() {
    const user = auth?.currentUser;
    if (!isOpen() || !isFirestoreReady() || !uid || uid !== profileOwner() ||
        uid !== authState.user?.uid || user?.uid !== uid || user.isAnonymous || !user.emailVerified) {
      throw new Error('Sessione cambiata. Riapri la sincronizzazione con un account verificato.');
    }
  }

  function folder() {
    check();
    return collection(db, 'users', uid, 'settings_profiles');
  }

  async function list() {
    const snapshot = await getDocsFromServer(folder());
    check();
    const profiles = new Map();
    for (const item of snapshot.docs) {
      const row = item.data();
      if (row.schema !== 1 || !row.updatedAt?.toMillis || typeof row.version !== 'string') {
        throw new Error('Profilo incompatibile. Aggiorna InkNote prima di continuare.');
      }
      const general = item.id === 'general';
      if (!general && !validDeviceId(item.id)) throw new Error('Identificativo dispositivo non valido.');
      profiles.set(item.id, {
        id: item.id, name: general ? '' : deviceName(row.name),
        os: row.os, version: row.version, updatedAt: row.updatedAt,
        values: readProfileValues(general ? 'general' : 'device', row.values)
      });
    }
    return profiles;
  }

  // Also compare on every Firestore retry. A successful retry must never
  // silently overwrite a different revision than the one the user confirmed.
  async function commit(known, changes) {
    const base = folder();
    const refs = changes.map(({ id }) => {
      if (id !== 'general' && !validDeviceId(id)) throw new Error('Profilo non valido.');
      return doc(base, id);
    });
    await runTransaction(db, async tx => {
      check();
      const docs = await Promise.all(refs.map(ref => tx.get(ref)));
      check();
      for (const [i, change] of changes.entries()) {
        const { id, action } = change;
        const previous = known.get(id);
        const live = docs[i].data();
        if (previous ? !previous.updatedAt.isEqual(live?.updatedAt) : live !== undefined) {
          throw new Error('La copia cloud è cambiata. Aggiorna l’elenco e riprova.');
        }
        if (action === 'check') continue;
        if (action === 'remove') {
          tx.delete(refs[i]);
        } else if (action === 'rename' && previous && id !== 'general') {
          tx.update(refs[i], { name: deviceName(change.name), updatedAt: serverTimestamp() });
        } else if (action === 'upload') {
          const general = id === 'general';
          tx.set(refs[i], {
            schema: 1, updatedAt: serverTimestamp(), version: RELEASE_INFO.version,
            ...(general ? {} : { name: deviceName(change.name), os: change.os }),
            values: readProfileValues(general ? 'general' : 'device', change.values)
          });
        } else throw new Error('Operazione non valida.');
      }
    });
    check();
  }
  return { list, commit, check };
}
