// Accesso sperimentale, indipendente dal piano commerciale. Avvia la lettura
// solo quando si usa il menu interessato; non persiste permessi sul dispositivo.
export function createBetaAccess({ currentUser, watch, onChange }) {
  let session = null;
  let requested = false;

  function verifiedUid() {
    const user = currentUser();
    return user?.emailVerified && !user.isAnonymous ? user.uid : null;
  }

  function grants(feature) {
    return !!session && session.uid === verifiedUid() && session.flags?.[feature] === true;
  }

  function reset() {
    const previous = session;
    session = null;
    previous?.stop?.();
    onChange({ confirmed: true });
  }

  function refresh() {
    const uid = verifiedUid();
    if (session && session.uid !== uid) reset();
    if (!requested || !uid || session) return;

    const entry = { uid, flags: null };
    session = entry;
    const fail = () => {
      if (session === entry) reset();
    };
    try {
      entry.stop = watch(uid, snapshot => {
        if (session !== entry || uid !== verifiedUid()) return;
        // Non fidarsi dei dati locali o di scritture ancora da convalidare.
        const { fromCache, hasPendingWrites } = snapshot.metadata;
        const confirmed = !fromCache && !hasPendingWrites;
        entry.flags = confirmed ? snapshot.data() : null;
        onChange({ confirmed });
      }, fail);
    } catch { fail(); }
  }

  return {
    refresh,
    request() { requested = true; refresh(); },
    // Un import asincrono può terminare dopo il logout o un cambio account.
    ticket(feature) {
      const owner = session;
      return grants(feature) ? () => session === owner && grants(feature) : null;
    },
    grants
  };
}
