/**
 * @module main
 *
 * COMPOSITION ROOT. Unico entry point dell'app.
 *
 * Ordine di boot (non modificare — l'ordine conta):
 *   1. mountLibraryPage() + mountNotebookPage()
 *      + mountToolbar() + mountSettingsModal() + mountPagesSidebar() → markup nel DOM
 *   2. initSettings()                          → applica tema/dock al body
 *   3. initToolbarSettings(null)               → default toolbar (no notebook)
 *   4. initDB()                                → apre IndexedDB
 *   5. initEditorHandlers() + bindEditorUI() + bindLibraryUI()
 *   6. onSettingsChanged / onToolbarSettingsChanged (subscription)
 *   7. renderLibraryView() + setupViewportGestures() + setupKeyboardShortcuts()
 *
 * NOTA ordine mount:
 *   - mountLibraryPage()    → crea #libraryView + #newNotebookModal
 *   - mountNotebookPage()   → crea #toolbarMount, #viewport, lazo bar, zoom, undo/redo
 *   - mountToolbar()        → riempie #toolbarMount e crea #mainHeader (necessario per
 *                             pages-sidebar che misura l'header)
 *   - mountSettingsModal()  → crea il modale impostazioni
 *   - mountPagesSidebar()   → sidebar pagine (dipende dall'header)
 *   Tutti prima di initSettings().
 *
 * Subscription attive:
 *   - settings:changed → ridisegna pagine se cambia tema
 *   - toolbar-settings:changed → riallinea UI + scheduleSave (escluso activeTool)
 *
 * @see core/types.js
 */

import './shared/ui-components/ui-overlays.css';
import { initDB, getActiveLibraryOwnerUid } from './shared/persistence/db.js';
import { initPlatform } from './shared/core/platform.js';
import { initDeviceProfile } from './notebook/platform/profiles/index.js';
import { initSettings, reloadAccountSettings, onSettingsChanged, getSettings, updateSettings } from './shared/core/app-settings.js';
import {
  initToolbarSettings, onToolbarSettingsChanged,
  getToolbarSettingsForSave, getInitialNewNotebookToolbarSettings
} from './notebook/toolbar/toolbar-settings.js';
import { state } from './shared/core/state.js';
import {
  centerViewport, scheduleResolutionRefresh
} from './notebook/editor/pages.js';
import { viewportCompositor } from './notebook/editor/viewport-compositor.js';
import {
  hideSelectionStylePopover,
  isSelectionStylePopoverOpen,
  hidePasteContextMenu,
  isPasteContextMenuOpen
} from './notebook/tools/selection/lazo.js';
import { commitActiveTextBox, resetTextToolState } from './notebook/tools/text.js';
import { normalizeTextBoxes } from './notebook/tools/text-helpers.js';
import { registerHistoryTextAdapters } from './notebook/history/history.js';
import { setupViewportGestures } from './notebook/viewport/gestures.js';
import { setupKeyboardShortcuts } from './notebook/shortcuts/keyboard.js';
import { openHelpModal } from './notebook/shortcuts/shortcuts-modal.js';
import {
  renderRecentColors, applyActiveToolToUI,
  applySnapTogglesToUI, applyEraserLevelToUI,
  mountToolbar, hideColorPickerPopover, hidePagePopover, closeToolbarMenu,
  hideToolConfigPopover, isToolConfigPopoverOpen,
  hideShapesPopover, isShapesPopoverOpen,
  hideCadPopover, isCadPopoverOpen, stopWallTool
} from './notebook/toolbar/toolbar.js';
import {
  initEditorHandlers, returnToLibrary, isEditorActive,
  openNotebook, closeNotebookIfOpen, flushActiveEditorBeforeLeave,
  getActiveOrOpeningNotebookId, releaseBackgroundMemory
} from './notebook/editor/editor.js';
import { bindEditorUI } from './notebook/editor/ui-bindings.js';
import { mountLibraryPage } from './library/library-page.js';
import { mountNotebookPage } from './notebook/notebook-page.js';
import { profileOwner, setProfileOwner } from './shared/core/profile-scope.js';
import { resetSymbolCalibrationSession } from './notebook/tools/shapes/symbol-calibration-modal.js';
import { mountSettingsModal, closeSettingsModal } from './shared/settings/settings-modal.js';
import { initSettingsPressurePreview } from './notebook/tools/pressure-preview.js';
import { mountPagesSidebar } from './notebook/pages-sidebar/pages-sidebar.js';
import {
  renderLibraryView, bindLibraryUI,
  registerLibraryNotebookHandlers,
  setLibraryLoading, resetLibraryForAccountSwitch,
  getCurrentFolderId, setCurrentFolderId, getParentFolderId,
  isSelectionModeActive, exitSelectionMode,
  hasActiveLibrarySearch, clearLibrarySearch
} from './library/library.js';
import { hasPendingSave, scheduleSave } from './shared/persistence/autosave.js';
import { registerSessionAdapters, getCurrentNotebook } from './shared/persistence/session.js';
import { bindSyncDbTombstoneListeners } from './shared/persistence/sync/sync-helpers.js';
import {
  registerSyncNotebookHandlers,
  openCloudSyncModal,
  refreshUserMenuSyncBadge
} from './shared/persistence/sync/sync-ui.js';
import { registerBackupNotebookHandlers } from './shared/persistence/backup/backup-import.js';
import {
  initSharingSession,
  openSharingModal,
  copyMyInviteLink,
  handleGoogleAuthError
} from './shared/sharing/sharing-ui.js';
import {
  closeAllAuthDropdowns,
  registerAuthLifecycleHandlers,
  waitForInitialAuthTransition
} from './library/library-auth.js';
import { isUserMenuOpen } from './shared/ui-components/user-menu.js';
import { terminateWorker } from './shared/persistence/serialization-cloud.js';
import {
  renderLibraryThumbnailsOffThread,
  terminateRenderWorker
} from './notebook/render/render-worker-client.js';
import { terminateRecognitionWorker } from './notebook/tools/shapes/recognition-worker-client.js';
import { terminatePdfExportWorker } from './notebook/editor/pdf-export-client.js';
import {
  bindThumbnailInvalidationListeners,
  registerThumbnailOffThreadRenderer,
  invalidateNotebookThumbnails,
  clearThumbnailMemoryCache
} from './shared/persistence/thumbnail-service.js';
import { handleRedirectResult, waitForInitialAuth } from './shared/auth/firebase.js';
import { emit, on } from './shared/core/events.js';
import { showToast, showStatusBadge } from './shared/ui-components/toast.js';
import { initBackNavigation } from './shared/core/back-navigation.js';
import { setupSystemMenuSuppression } from './shared/core/system-menu-guard.js';
import { closeTopModal } from './shared/ui-components/modal.js';
import {
  initTabSync,
  setTabSyncOwnerResolver,
  shouldAcceptTabEventForOwner
} from './shared/core/tab-sync.js';
import { initPWA } from './shared/pwa/pwa.js';
import { CompatibilityError } from './shared/persistence/compatibility.js';
import { showCompatibilityDialog } from './shared/ui-components/compatibility-dialog.js';
import { shouldMountDesktopAuthBridge } from './shared/platform/desktop-bridge.js';
import { mountDesktopAuthBridge } from './shared/auth/desktop-auth-bridge.js';

window.addEventListener('load', async () => {
  if (shouldMountDesktopAuthBridge(window.location.search, window)) {
    mountDesktopAuthBridge();
    return;
  }

  // 0. Piattaforma e listener input runtime (OS, device, hybrid, DPR, lastPointerType).
  initPlatform({ targetState: state });
  initDeviceProfile(state.platform);

  // 1. Store globale impostazioni prima del mount UI (tema, dock, handedness,
  //    palm rejection, sidebar pagine): usa solo `documentElement`/`body` e `localStorage`.
  initSettings();

  // 2. Pagine e componenti grafiche.
  //    Ordine: pagine (library + notebook) → toolbar → settings modal → pages sidebar.
  //    La sidebar misura #mainHeader al mount, quindi va DOPO la toolbar.
  mountLibraryPage();
  setLibraryLoading(true, {
    title: 'Caricamento libreria...',
    subtitle: 'Verifica account e archivio locale in corso'
  });
  mountNotebookPage();
  mountToolbar();
  mountSettingsModal();
  mountPagesSidebar();

  // 3. Store toolbar: default all'avvio (nessun notebook aperto).
  //    Emette `toolbar-settings:changed` con changed=['init'], ma la
  //    subscription (punto 7) non è ancora registrata: nessuno cattura
  //    l'evento. La UI iniziale viene sincronizzata al punto 8.
  initToolbarSettings(null);

  // 4. Init IndexedDB + eventi multi-tab DB.
  window.addEventListener('inknote:db-blocked', () => {
    showToast('Database bloccato da un’altra scheda. Chiudi o ricarica le altre schede.', '⚠️', 6000);
  });
  window.addEventListener('inknote:db-version-change', () => {
    const pending = hasPendingSave() || state.isDrawing || !!state.currentStroke;
    showCompatibilityDialog(new CompatibilityError(pending
      ? 'Un’altra scheda ha aggiornato la libreria. Torna al quaderno e metti al sicuro le modifiche non salvate prima di ricaricare.'
      : 'Un’altra scheda ha aggiornato la libreria locale.'), { library: !pending, closeLabel: 'Torna al quaderno' });
  });

  bindSyncDbTombstoneListeners();
  registerThumbnailOffThreadRenderer(renderLibraryThumbnailsOffThread);
  bindThumbnailInvalidationListeners();
  on('autosave:status', (detail) => {
    if (!detail) return;
    if (detail.label) showStatusBadge(detail.label);
    if (detail.shouldNotifyQuota) {
      showToast('Spazio di archiviazione esaurito. Esporta un backup o libera spazio.', '⚠️', 6000);
    }
  });

  try {
    await initDB();
  } catch (err) {
    console.error('[main] initDB failed:', err);
    if (err?.name === 'VersionError') {
      setLibraryLoading(false);
      showCompatibilityDialog(new CompatibilityError(
        'La libreria su questo dispositivo è stata aggiornata da una versione più recente di InkNote.'
      ), { library: true });
      return;
    }
    showToast(err?.name === 'LegacyArchiveError' ? err.message
        : 'Archivio locale non disponibile: impossibile salvare o aprire i quaderni.', '❌', 7000);
  }

  // 4b. Handler editor + adapter cross-layer + binding UI IMMEDIATI (non bloccati da Auth/Redirect).
  registerSessionAdapters({ getToolbarSettingsForSave, normalizeTextBoxes });
  registerHistoryTextAdapters({ commitActiveTextBox, resetTextToolState });
  registerSyncNotebookHandlers({ openNotebook, closeNotebookIfOpen });
  registerBackupNotebookHandlers({ closeNotebookIfOpen });
  registerLibraryNotebookHandlers({
    openNotebook,
    closeNotebookIfOpen,
    getInitialNewNotebookToolbarSettings
  });
  registerAuthLifecycleHandlers({
    onBeforeAccountSwitch: async ({ manualLogout = false } = {}) => {
      // Only a user-initiated logout can be cancelled before Firebase signs out.
      if (manualLogout && getCurrentNotebook()) return returnToLibrary();
      const activeId = getActiveOrOpeningNotebookId();
      if (activeId || isEditorActive()) {
        try {
          await flushActiveEditorBeforeLeave({ deselect: true });
        } catch (err) {
          console.warn('[main] flush before account switch failed:', err);
        }
        if (activeId) {
          closeNotebookIfOpen(activeId);
        }
        document.getElementById('libraryView')?.classList.remove('hidden');
      }
    },
    onResetLibrary: resetLibraryForAccountSwitch,
    onSetLoading: setLibraryLoading,
    onAccountChanged: async ({ uid, profileMoved }) => {
      if (profileMoved || profileOwner() !== uid) {
        closeSettingsModal();
        emit('settings:profile-switch');
        terminateRecognitionWorker();
        setProfileOwner(uid);
        resetSymbolCalibrationSession();
        reloadAccountSettings();
      }
      await renderLibraryView();
    },
    onInitSharingSession: initSharingSession,
    onOpenSharing: openSharingModal,
    onCopyInvite: copyMyInviteLink,
    onHandleAuthError: handleGoogleAuthError,
    onOpenSync: openCloudSyncModal,
    onRefreshSyncBadge: refreshUserMenuSyncBadge
  });
  on('help:open', (detail) => openHelpModal(detail || { tab: 'guide' }));

  initEditorHandlers();
  bindEditorUI();
  initSettingsPressurePreview();
  bindLibraryUI();

  // 5. Al cambio tema effettivo (manuale o da sistema) ridisegna il viewport unificato.
  onSettingsChanged(({ changed }) => {
    if (!changed.includes('theme') && !changed.includes('theme.effective')) return;
    viewportCompositor.renderNow();
  });

  // 6. All'init/reset toolbar-settings (openNotebook, resetToolbarSettings)
  //    riallinea la UI della toolbar ai nuovi valori.
  onToolbarSettingsChanged(({ changed }) => {
    if (changed.includes('init') || changed.includes('reset')) {
      applyActiveToolToUI();
      applySnapTogglesToUI();
      applyEraserLevelToUI();
      renderRecentColors();
      return;
    }
    // Cambio preferenza toolbar o strumento attivo (activeTool, colore,
    // spessore, smoothing, snap, compact, gomma, colori recenti): persisti.
    scheduleSave({ markDirty: false });
  });

  // 7. Attiva subito viewport, gesti penna/touch, scorciatoie e navigazione senza attendere rete/Auth.
  centerViewport();
  setupSystemMenuSuppression();
  setupViewportGestures();
  setupKeyboardShortcuts();
  initBackNavigation({
    isEditorOpen: isEditorActive,
    onReturnToLibrary: async ({ fromPopstate, targetFolderId }) => {
      setCurrentFolderId(targetFolderId ?? null, { render: false });
      await returnToLibrary({ fromPopstate });
    },
    onNavigateFolder: (folderId) => setCurrentFolderId(folderId, { render: true }),
    getCurrentFolderId,
    getParentFolderId,
    onDismissTransientUI: _dismissTopTransientUI,
    onExitPrompt: () => showToast('Premi ancora Indietro per uscire', '↩️')
  });
  applyActiveToolToUI();
  applySnapTogglesToUI();
  renderRecentColors();

  // 8. Coordinamento multi-tab (BroadcastChannel) e supporto PWA offline/installabile.
  setTabSyncOwnerResolver(getActiveLibraryOwnerUid);
  initTabSync({
    'library:mutated': (payload) => {
      if (!shouldAcceptTabEventForOwner(payload, getActiveLibraryOwnerUid())) return;
      if (Array.isArray(payload?.overwrittenIds)) {
        for (const id of payload.overwrittenIds) {
          invalidateNotebookThumbnails(id);
        }
      } else if (payload?.notebookId) {
        invalidateNotebookThumbnails(payload.notebookId, { persistDelete: false });
      }
      const activeId = getActiveOrOpeningNotebookId();
      if (activeId && Array.isArray(payload?.overwrittenIds) && payload.overwrittenIds.includes(activeId)) {
        closeNotebookIfOpen(activeId);
        showToast('Quaderno sovrascritto da un’altra scheda.', 'ℹ️', 5000);
      }
      if (!isEditorActive()) {
        renderLibraryView();
      }
    },
    'notebook:deleted': (payload) => {
      if (!shouldAcceptTabEventForOwner(payload, getActiveLibraryOwnerUid())) return;
      const deletedIds = Array.isArray(payload?.notebookIds) ? payload.notebookIds : [];
      for (const id of deletedIds) {
        invalidateNotebookThumbnails(id, { persistDelete: false });
      }
      const activeId = getActiveOrOpeningNotebookId();
      if (activeId && deletedIds.includes(activeId)) {
        closeNotebookIfOpen(activeId);
        showToast('Quaderno eliminato da un’altra scheda.', '⚠️', 5000);
      }
      if (!isEditorActive()) {
        renderLibraryView();
      }
    },
    'notebook:saved': (payload) => {
      if (!shouldAcceptTabEventForOwner(payload, getActiveLibraryOwnerUid())) return;
      if (payload?.notebookId) {
        // IndexedDB is shared. The writing tab already removed stale variants.
        invalidateNotebookThumbnails(payload.notebookId, { persistDelete: false });
      }
      const current = getCurrentNotebook();
      if (current && payload?.notebookId === current.id) {
        showToast('Attenzione: questo quaderno è stato modificato anche in un’altra scheda.', '⚠️', 5000);
      } else if (!isEditorActive()) {
        renderLibraryView();
      }
    },
    'cloud:sync-completed': (payload) => {
      if (!shouldAcceptTabEventForOwner(payload, getActiveLibraryOwnerUid())) return;
      clearThumbnailMemoryCache();
      const activeId = getActiveOrOpeningNotebookId();
      if (activeId && payload?.openNotebookId && payload.openNotebookId === activeId) {
        if (payload.deletedOpenNotebook) {
          closeNotebookIfOpen(activeId);
          showToast('Quaderno rimosso dalla sincronizzazione in un’altra scheda.', '⚠️', 5000);
        } else if (payload.updatedOpenNotebook) {
          showToast('Quaderno aggiornato dal cloud in un’altra scheda. Riaprilo dalla libreria.', 'ℹ️', 6000);
        }
      }
      if (!isEditorActive()) {
        renderLibraryView();
      }
    }
  });

  initPWA({
    installBtn: document.getElementById('pwaInstallBtn'),
    offlineIndicator: document.getElementById('offlineStatusBadge'),
    onUpdateAvailable: () => {
      showToast('Nuova versione disponibile: ricarica per aggiornare.', 'sparkles', 6000);
    }
  });

  window.addEventListener('resize', scheduleResolutionRefresh);

  // 9. Gestisci il redirect OAuth e la risoluzione Auth iniziale in background
  //    senza mai congelare hover/click/scrittura all'avvio su Surface o desktop.
  void handleRedirectResult().catch((err) => {
    console.error('[main] redirect handler failed:', err);
  });

  void (async () => {
    await waitForInitialAuth(900);
    let initialTransitionResolved = false;
    await Promise.race([
      waitForInitialAuthTransition().then(() => { initialTransitionResolved = true; }),
      new Promise((resolve) => setTimeout(resolve, 650))
    ]);
    if (!initialTransitionResolved) {
      setLibraryLoading(false);
      await renderLibraryView();
    }
  })();
});

function _dismissTopTransientUI() {
  const modalDismiss = closeTopModal('back');
  if (modalDismiss) {
    return modalDismiss.closed
      ? `modal:${modalDismiss.id}`
      : `modal-locked:${modalDismiss.id}`;
  }

  if (isUserMenuOpen()) {
    closeAllAuthDropdowns();
    return 'user-auth-menu';
  }

  if (isEditorActive()) {
    const toolbarMenu = document.getElementById('toolbarMenuPanel');
    if (toolbarMenu && !toolbarMenu.classList.contains('hidden')) {
      closeToolbarMenu();
      return 'toolbar-menu';
    }
    if (isPasteContextMenuOpen()) {
      hidePasteContextMenu();
      return 'paste-context-menu';
    }
    if (isSelectionStylePopoverOpen()) {
      hideSelectionStylePopover();
      return 'selection-style-popover';
    }
    if (isToolConfigPopoverOpen()) {
      hideToolConfigPopover();
      return 'tool-config-popover';
    }
    if (isShapesPopoverOpen()) {
      hideShapesPopover();
      return 'shapes-popover';
    }
    if (isCadPopoverOpen()) {
      hideCadPopover();
      return 'cad-popover';
    }
    const colorPopover = document.getElementById('colorPickerPopover');
    if (colorPopover && !colorPopover.classList.contains('hidden')) {
      hideColorPickerPopover();
      return 'color-popover';
    }
    const pagePopover = document.getElementById('pagePopover');
    if (pagePopover && !pagePopover.classList.contains('hidden')) {
      hidePagePopover();
      return 'page-popover';
    }
    if (stopWallTool()) return 'cad-wall';
    return null;
  }

  if (isSelectionModeActive()) {
    exitSelectionMode();
    return 'selection-mode';
  }
  if (hasActiveLibrarySearch()) {
    clearLibrarySearch();
    return 'library-search';
  }
  if (getCurrentFolderId() === null && getSettings().libraryOnlyFavorites) {
    updateSettings({ libraryOnlyFavorites: false });
    renderLibraryView();
    return 'favorites-filter';
  }
  return null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushActiveEditorBeforeLeave({ deselect: false });
    releaseBackgroundMemory();
  } else if (document.visibilityState === 'visible' && isEditorActive()) {
    viewportCompositor.scheduleRender();
  }
});

// Best effort only: the browser can still terminate a background tab.
window.addEventListener('beforeunload', (event) => {
  if (!getCurrentNotebook() || !hasPendingSave()) return;
  event.preventDefault();
  event.returnValue = true;
});

window.addEventListener('pagehide', (e) => {
  flushActiveEditorBeforeLeave({ deselect: !e.persisted });
  if (!e.persisted) {
    terminateWorker();
    terminateRenderWorker();
    terminateRecognitionWorker();
    terminatePdfExportWorker();
  }
});
