// ============================================================
// LIBRERIA — AUTENTICAZIONE GOOGLE & UI PROFILO + ISOLAMENTO ACCOUNT
// ============================================================

import { escapeHtml } from '../shared/core/helpers.js';
import { emit } from '../shared/core/events.js';
import { showToast } from '../shared/ui-components/toast.js';
import { chooseGuestData } from './guest-claim-dialog.js';
import { inspectGuestProfile, guestClaimSummary } from './guest-profile.js';
import { authState } from '../shared/core/state.js';
import { auth, signInWithGoogle, signOutGoogle, onAuthChange } from '../shared/auth/firebase.js';
import {
  isTauriRuntime,
  hasActiveDesktopOAuth,
  cancelActiveDesktopOAuth
} from '../shared/platform/desktop-bridge.js';
import {
  setActiveLibraryOwnerUid,
  getGuestLibrarySummary,
  assignGuestLibraryItemsToOwner
} from '../shared/persistence/db.js';
import {
  normalizeOwnerUid,
  shouldPromptGuestClaim,
  getDismissedGuestClaimSignature,
  setDismissedGuestClaimSignature
} from '../shared/persistence/db-scope-helpers.js';
import { showProgressDialog } from '../shared/ui-components/progress-dialog.js';
import { broadcastTabEvent } from '../shared/core/tab-sync.js';
import {
  initUserMenu,
  toggleUserMenuForTrigger,
  closeUserMenu,
  syncUserMenuUser
} from '../shared/ui-components/user-menu.js';

const AVATAR_PALETTE = [
  '#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b',
  '#10b981', '#14b8a6', '#06b6d4', '#3b82f6', '#a855f7'
];

const GUEST_ICON_SVG = `
  <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>
  </svg>
`;

const AUTH_SPINNER_SVG = `
  <span class="w-4 h-4 rounded-full border-2 border-indigo-600 dark:border-indigo-400 border-t-transparent animate-spin" aria-hidden="true"></span>
`;

let _currentAccountUid;
let _authQueue = Promise.resolve();
let _authBusy = false;
let _authBusyKind = null; // 'signin' | 'logout' | null
let _initialTransitionDone = false;
let _resolveInitialTransition = null;
const _initialTransitionPromise = new Promise((resolve) => {
  _resolveInitialTransition = resolve;
});

let _lifecycleHandlers = {
  onBeforeAccountSwitch: null,
  onAccountChanged: null,
  onSetLoading: null,
  onResetLibrary: null,
  onInitSharingSession: null,
  onOpenSharing: null,
  onCopyInvite: null,
  onHandleAuthError: null,
  onOpenSync: null,
  onRefreshSyncBadge: null
};

export function registerAuthLifecycleHandlers({
  onBeforeAccountSwitch,
  onAccountChanged,
  onSetLoading,
  onResetLibrary,
  onInitSharingSession,
  onOpenSharing,
  onCopyInvite,
  onHandleAuthError,
  onOpenSync,
  onRefreshSyncBadge
} = {}) {
  _lifecycleHandlers = {
    onBeforeAccountSwitch: typeof onBeforeAccountSwitch === 'function' ? onBeforeAccountSwitch : null,
    onAccountChanged: typeof onAccountChanged === 'function' ? onAccountChanged : null,
    onSetLoading: typeof onSetLoading === 'function' ? onSetLoading : null,
    onResetLibrary: typeof onResetLibrary === 'function' ? onResetLibrary : null,
    onInitSharingSession: typeof onInitSharingSession === 'function' ? onInitSharingSession : null,
    onOpenSharing: typeof onOpenSharing === 'function' ? onOpenSharing : null,
    onCopyInvite: typeof onCopyInvite === 'function' ? onCopyInvite : null,
    onHandleAuthError: typeof onHandleAuthError === 'function' ? onHandleAuthError : null,
    onOpenSync: typeof onOpenSync === 'function' ? onOpenSync : null,
    onRefreshSyncBadge: typeof onRefreshSyncBadge === 'function' ? onRefreshSyncBadge : null
  };
}

export function waitForInitialAuthTransition() {
  if (_initialTransitionDone) return Promise.resolve();
  return _initialTransitionPromise;
}

function _colorFromString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash * 31) + str.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

function _getInitials(user) {
  const name = user.displayName || user.email || '';
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function _renderAvatarHtml(user, size) {
  if (user.photoURL) {
    return `<img src="${escapeHtml(user.photoURL)}" alt="" class="w-full h-full object-cover" referrerpolicy="no-referrer">`;
  }
  const initials = _getInitials(user);
  const bg = _colorFromString(user.email || user.displayName || user.uid || '');
  return `<span class="flex items-center justify-center w-full h-full text-white font-bold" style="background-color: ${bg}; font-size: ${Math.round(size * 0.4)}px;">${escapeHtml(initials)}</span>`;
}

function _syncTriggerButtonDOM(btnId, contentId) {
  const btn = document.getElementById(btnId);
  const content = document.getElementById(contentId);
  if (!btn || !content) return;

  const canCancelPendingSignIn = _authBusy && _authBusyKind === 'signin' && isTauriRuntime();
  btn.disabled = _authBusy && !canCancelPendingSignIn;

  if (_authBusy) {
    btn.title = canCancelPendingSignIn
      ? 'Accesso in corso — clicca per annullare'
      : 'Operazione account in corso...';
    content.className = 'flex items-center justify-center w-full h-full';
    content.innerHTML = AUTH_SPINNER_SVG;
    return;
  }

  if (authState.user) {
    btn.title = 'Profilo';
    btn.setAttribute('aria-haspopup', 'menu');
    content.className = 'flex items-center justify-center w-full h-full';
    content.innerHTML = _renderAvatarHtml(authState.user, 40);
  } else {
    btn.title = 'Accedi con Google';
    btn.removeAttribute('aria-haspopup');
    btn.setAttribute('aria-expanded', 'false');
    content.className = 'flex items-center justify-center w-full h-full text-base';
    content.innerHTML = GUEST_ICON_SVG;
  }
}

function _updateAuthUI() {
  _syncTriggerButtonDOM('authBtn', 'authBtnContent');
  _syncTriggerButtonDOM('editorAuthBtn', 'editorAuthBtnContent');
  const avatarHtml = authState.user ? _renderAvatarHtml(authState.user, 40) : '';
  syncUserMenuUser(authState.user, avatarHtml);
  _lifecycleHandlers.onRefreshSyncBadge?.(authState.user);
  emit('auth:changed', { user: authState.user });
}

export function closeAllAuthDropdowns() {
  closeUserMenu();
}

function _formatGuestCountSummary(notebooksCount, foldersCount) {
  const parts = [];
  if (notebooksCount > 0) {
    parts.push(`${notebooksCount} quadern${notebooksCount === 1 ? 'o' : 'i'}`);
  }
  if (foldersCount > 0) {
    parts.push(`${foldersCount} raccolt${foldersCount === 1 ? 'a' : 'e'}`);
  }
  return parts.join(' e ');
}

let _claimController;

async function _maybePromptClaimGuestItems(accountUser, { isInitial = false } = {}) {
  const uid = normalizeOwnerUid(accountUser?.uid);
  if (!uid) return;
  const controller = new AbortController();
  _claimController = controller;
  const isCurrent = () => !controller.signal.aborted && uid === _currentAccountUid &&
    auth?.currentUser?.uid === uid && !auth.currentUser.isAnonymous;

  let library;
  let profile;
  try {
    library = await getGuestLibrarySummary();
  } catch {
    showToast('Impossibile controllare i quaderni ospite.', '⚠️');
  }
  if (!isCurrent()) return;
  try {
    profile = inspectGuestProfile(uid);
  } catch {
    showToast('Impossibile leggere le preferenze o la grafia. I dati restano sul dispositivo.', '⚠️');
  }

  const summary = guestClaimSummary(library, profile);
  if (!shouldPromptGuestClaim({
    uid, guestSummary: summary, signature: summary.signature,
    dismissedSignature: isInitial ? getDismissedGuestClaimSignature(uid) : ''
  })) return;

  const choice = await chooseGuestData({
    accountLabel: accountUser.email || accountUser.displayName || 'Google',
    libraryLabel: library?.hasGuestItems ? _formatGuestCountSummary(library.notebooksCount, library.foldersCount) : '',
    profile, signal: controller.signal
  });
  if (!isCurrent()) return;
  if (!choice) {
    setDismissedGuestClaimSignature(uid, summary.signature);
    return;
  }

  const progress = showProgressDialog('Associazione al profilo…');
  const moved = {};
  try {
    if (choice.library) {
      const res = await assignGuestLibraryItemsToOwner(uid, library.signature, isCurrent);
      moved.library = true;
      broadcastTabEvent('library:mutated', {
        source: 'claim-guest', ownerUid: uid, affectedOwnerUids: [null, uid]
      });
      if (!isCurrent()) return;
      emit('library:guest-claimed', { uid, ...res });
    }
    if (choice.preferences || choice.handwriting) {
      profile.move(choice);
      moved.preferences = choice.preferences;
      moved.handwriting = choice.handwriting;
    }
    setDismissedGuestClaimSignature(uid, guestClaimSummary(library, profile, moved).signature);
    showToast('Dati selezionati associati all’account su questo dispositivo.', '✅');
  } catch (error) {
    if (!isCurrent()) return;
    const prefix = moved.library ? 'Quaderni e raccolte associati. ' : '';
    const message = error?.name === 'QuotaExceededError'
      ? 'Spazio insufficiente. Le preferenze e la grafia restano nel profilo ospite.'
      : 'Associazione incompleta. Controlla i dati ospite e riprova al prossimo accesso.';
    showToast(prefix + message, '⚠️');
  } finally {
    progress.close();
    if (isCurrent() && (moved.library || moved.preferences || moved.handwriting)) {
      await _lifecycleHandlers.onAccountChanged?.({
        uid, user: accountUser, isInitial: false, switchedAccount: false,
        profileMoved: !!(moved.preferences || moved.handwriting)
      });
    }
  }
}

async function _processAuthTransition(accountUser) {
  const nextUid = normalizeOwnerUid(accountUser?.uid);
  const isInitial = _currentAccountUid === undefined;
  const prevUid = isInitial ? null : _currentAccountUid;
  const switchedAccount = !isInitial && prevUid !== nextUid;

  if (switchedAccount) {
    _lifecycleHandlers.onSetLoading?.(true, {
      title: nextUid ? 'Cambio account...' : 'Chiusura sessione...',
      subtitle: nextUid ? 'Caricamento della libreria dell’account' : 'Caricamento dei quaderni senza account'
    });
    await _lifecycleHandlers.onBeforeAccountSwitch?.({ prevUid, nextUid });
    _lifecycleHandlers.onResetLibrary?.();
  }

  _currentAccountUid = nextUid;
  setActiveLibraryOwnerUid(nextUid);
  authState.user = accountUser;
  authState.loading = false;
  _updateAuthUI();

  void _lifecycleHandlers.onInitSharingSession?.(accountUser);

  try {
    await _lifecycleHandlers.onAccountChanged?.({
      uid: nextUid,
      user: accountUser,
      isInitial,
      switchedAccount
    });
  } finally {
    _lifecycleHandlers.onSetLoading?.(false);
    if (!_initialTransitionDone) {
      _initialTransitionDone = true;
      _resolveInitialTransition?.();
    }
  }

  if (accountUser && nextUid && (isInitial || switchedAccount)) {
    await _maybePromptClaimGuestItems(accountUser, { isInitial });
  }
}

function _enqueueAuthTransition(user) {
  const accountUser = user && !user.isAnonymous ? user : null;
  if (accountUser?.uid !== _currentAccountUid) _claimController?.abort();
  _authQueue = _authQueue
    .then(() => _processAuthTransition(accountUser))
    .catch((err) => {
      console.error('[auth] transition failed:', err);
      _lifecycleHandlers.onSetLoading?.(false);
      if (!_initialTransitionDone) {
        _initialTransitionDone = true;
        _resolveInitialTransition?.();
      }
    });
}

async function _handleAuthClick(triggerId) {
  if (_authBusy) {
    if (_authBusyKind === 'signin' && (hasActiveDesktopOAuth() || isTauriRuntime())) {
      const cancelled = await cancelActiveDesktopOAuth();
      if (cancelled) {
        showToast('Accesso annullato', 'ℹ️');
      } else {
        _authBusy = false;
        _authBusyKind = null;
        _updateAuthUI();
      }
    }
    return;
  }
  if (authState.loading) return;

  if (authState.user) {
    toggleUserMenuForTrigger(document.getElementById(triggerId));
    return;
  }

  _authBusy = true;
  _authBusyKind = 'signin';
  _updateAuthUI();
  try {
    const user = await signInWithGoogle();
    if (user) {
      showToast(`Benvenuto, ${user.displayName || user.email}!`, '👋');
    }
  } catch (err) {
    if (_lifecycleHandlers.onHandleAuthError) {
      await _lifecycleHandlers.onHandleAuthError(err);
    } else {
      console.error('[auth] signInWithGoogle failed:', err);
      showToast('Accesso Google non riuscito', '❌');
    }
  } finally {
    _authBusy = false;
    _authBusyKind = null;
    _updateAuthUI();
  }
}

async function _handleLogout() {
  if (_authBusy) return;
  closeAllAuthDropdowns();
  _authBusy = true;
  _authBusyKind = 'logout';
  _updateAuthUI();

  let progress;
  try {
    const prevUid = normalizeOwnerUid(authState.user?.uid);
    const allowed = await _lifecycleHandlers.onBeforeAccountSwitch?.({
      prevUid, nextUid: null, manualLogout: true
    });
    if (allowed === false) return;
    progress = showProgressDialog('Disconnessione in corso...');
    progress.update({ done: 0, total: 0, label: 'Chiusura sessione...' });
    _lifecycleHandlers.onSetLoading?.(true, {
      title: 'Disconnessione in corso...',
      subtitle: 'Ripristino libreria senza account'
    });
    await signOutGoogle();
    closeAllAuthDropdowns();
    showToast('Disconnesso', '👋');
  } catch (err) {
    console.error('[auth] signOut failed:', err);
    _lifecycleHandlers.onSetLoading?.(false);
    showToast('Logout fallito', '❌');
  } finally {
    _authBusy = false;
    _authBusyKind = null;
    _updateAuthUI();
    progress?.close();
  }
}

/**
 * Inizializza lo stato Firebase Auth e collega i controlli dell'header libreria ed editor.
 */
export function bindLibraryAuth() {
  onAuthChange((user) => {
    _enqueueAuthTransition(user);
  });

  initUserMenu({
    onOpenSync: () => { void _lifecycleHandlers.onOpenSync?.(); },
    onOpenSharing: () => _lifecycleHandlers.onOpenSharing?.({ initialTab: 'inbox' }),
    onCopyInvite: () => { void _lifecycleHandlers.onCopyInvite?.(); },
    onLogout: _handleLogout
  });

  document.getElementById('authBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    void _handleAuthClick('authBtn');
  });

  document.getElementById('editorAuthBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    void _handleAuthClick('editorAuthBtn');
  });

  _updateAuthUI();
}
