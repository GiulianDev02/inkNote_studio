import { doc, onSnapshot } from 'firebase/firestore';
import { authState } from '../core/state.js';
import { on } from '../core/events.js';
import { auth, db, onAuthChange } from './firebase.js';
import { createFeatureAccess } from './feature-access.js';

export const features = createFeatureAccess({
  development: import.meta.env.DEV,
  currentUser: () => db ? auth?.currentUser : null,
  activeUid: () => authState.user?.uid,
  watch: (uid, next, error) => onSnapshot(doc(db, 'beta_testers', uid),
    { includeMetadataChanges: true }, next, error)
});

// Blocca subito i permessi precedenti; rivaluta quando il profilo è attivo.
onAuthChange(features.refresh);
on('auth:changed', features.refresh);
