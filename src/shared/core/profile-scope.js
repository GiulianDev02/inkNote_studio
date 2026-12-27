// The pre-account keys stay with the guest. A login never claims old samples.
let owner = null;

export function profileOwner() {
  return owner;
}

export function setProfileOwner(uid) {
  owner = uid || null;
}

export function profileKey(key) {
  return owner ? key + ':account:' + encodeURIComponent(owner) : key;
}
