import { createBetaAccess } from './beta-access.js';

// Le chiavi sono azioni dell'app, non nomi di piani né campi di Firestore.
// Il controllo locale non sostituisce le regole del server o le quote.
export function createFeatureAccess({ currentUser, activeUid, watch, development = false }) {
  const local = { local: true };
  const verified = { account: true, verified: true };
  const policies = new Map([
    ['cad.base', local],
    ['cad.parametric', development ? local : { beta: 'cadParametric' }],
    ['cloud.account', { account: true }],
    ['cloud.share', verified],
    ['cloud.sync', verified]
  ]);
  const betaListeners = new Set();
  const accountListeners = new Set();

  // Firebase può cambiare utente prima che sia pronta la nuova biblioteca.
  // Una nuova sessione con lo stesso UID non riattiva le operazioni precedenti.
  let session = null;
  function activeAccount() {
    const user = currentUser();
    const emailVerified = user?.emailVerified === true;
    if (!user?.uid || user.isAnonymous || user.uid !== activeUid()) {
      session = null;
    } else if (session?.uid !== user.uid || session.emailVerified !== emailVerified) {
      session = { uid: user.uid, emailVerified };
    }
    return session;
  }

  const beta = createBetaAccess({
    currentUser: activeAccount,
    watch,
    onChange: ({ confirmed }) => notify(betaListeners, confirmed)
  });

  function canUse(key) {
    const policy = policies.get(key);
    if (policy?.local) return true;
    if (policy?.beta) return beta.grants(policy.beta);
    if (!policy?.account) return false;
    const user = activeAccount();
    return !!user && (!policy.verified || user.emailVerified === true);
  }

  function notify(listeners, confirmed) {
    for (const { key, listener } of listeners) {
      listener(canUse(key), { confirmed });
    }
  }

  function subscribe(key, listener) {
    const policy = policies.get(key);
    listener(canUse(key), { confirmed: !policy?.beta || beta.confirmed });
    if (!policy || policy.local) return () => {};
    const listeners = policy.beta ? betaListeners : accountListeners;
    const subscription = { key, listener };
    listeners.add(subscription);
    return () => listeners.delete(subscription);
  }

  // Controllare di nuovo dopo un import o un'altra attesa asincrona.
  function ticket(key) {
    const policy = policies.get(key);
    if (policy?.beta) return beta.ticket(policy.beta);
    if (!canUse(key)) return null;
    if (policy.local) return () => true;
    const owner = activeAccount();
    return () => activeAccount() === owner;
  }

  return {
    canUse, subscribe, ticket,
    request(key) {
      if (policies.get(key)?.beta) beta.request();
    },
    refresh() {
      activeAccount();
      beta.refresh();
      notify(accountListeners, true);
    }
  };
}
