// Accesso sperimentale, indipendente dal piano commerciale. Avvia la lettura
// solo quando si usa il menu interessato; non persiste permessi sul dispositivo.
export function createBetaAccess({ currentUser, watch, onChange }) {
  let session = null;
  let requested = false;

  function verifiedUid() {
    const user = currentUser();
    return user?.emailVerified && !user.isAnonymous ? user.uid : null;
  }

  function grantToken(feature) {
    if (session && session.uid === verifiedUid()) return session.flags?.get(feature);
  }

  // Un permesso revocato e poi riattivato non deve riaprire un comando in attesa.
  function confirmedFlags(data, previous) {
    const flags = new Map();
    for (const [key, value] of Object.entries(data ?? {})) {
      if (value === true) flags.set(key, previous?.get(key) ?? Symbol(key));
    }
    return flags;
  }

  function reset() {
    const previous = session;
    session = null;
    previous?.stop?.();
    onChange({ confirmed: true });
  }

  function refresh() {
    if (!requested) return;
    const uid = verifiedUid();
    if (session && session.uid !== uid) reset();
    if (!uid || session) return;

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
        entry.flags = confirmed ? confirmedFlags(snapshot.data(), entry.flags) : null;
        onChange({ confirmed });
      }, fail);
    } catch { fail(); }
  }

  return {
    refresh,
    request() { requested = true; refresh(); },
    get confirmed() { return !!session?.flags && session.uid === verifiedUid(); },
    // Un import asincrono può terminare dopo il logout o un cambio account.
    ticket(feature) {
      const token = grantToken(feature);
      return token ? () => grantToken(feature) === token : null;
    },
    grants: feature => !!grantToken(feature)
  };
}
