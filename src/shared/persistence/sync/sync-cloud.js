/**
 * @module shared/persistence/sync/sync-cloud
 *
 * Motore di sincronizzazione Cloud MANUALE su Firestore.
 *   - Zero listener `onSnapshot` e zero scritture automatiche in background:
 *     ogni lettura/scrittura avviene esclusivamente su azione esplicita dell'utente.
 *   - Riconciliazione bidirezionale con tombstone per cartelle e quaderni.
 *   - Deduplicazione per pagina via SHA-256 (`pageId` immutabile) e chunking
 *     automatico oltre la soglia di sicurezza di 1 MiB per documento Firestore.
 */

import {
  Bytes,
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  writeBatch,
  query,
  where,
  serverTimestamp
} from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  isFirestoreReady
} from '../../auth/firebase.js';
import { ensureUserProfile } from '../../auth/user-profile.js';
import { features } from '../../auth/app-features.js';
import {
  loadAllFoldersFromDB,
  loadAllNotebooksFromDB,
  loadNotebookWithPages,
  saveFolderToDB,
  saveNotebookToDB,
  deleteNotebookFromDB,
  deleteLibraryItemsFromDB
} from '../db.js';
import { getCurrentNotebook } from '../session.js';
import { forceSave } from '../autosave.js';
import {
  compressPageForCloud,
  decompressPageBundle,
  reassembleCompressedPageFromChunks
} from '../serialization-cloud.js';
import { generatePageId } from '../../core/helpers.js';
import { rekeyNotebookPages } from '../notebook-page-copy.js';
import { checkExchange, protectedSyncIds } from '../compatibility.js';
import {
  SYNC_MODE_BIDIRECTIONAL,
  SYNC_MODE_PULL_CLOUD,
  chunkArray,
  runWithConcurrency,
  sanitizeCloudFolderPayload,
  sanitizeCloudNotebookPayload,
  sanitizeToolbarSettingsForCloud,
  sanitizePageOrder,
  assertCloudSyncPageLimit,
  computeFolderMetaSignature,
  computeNotebookMetaSignature,
  cloudFolderToLocalRecord,
  sortFoldersParentFirst,
  reconcileSyncSets,
  sha256Uint8Array,
  parseSyncTimestampMs,
  loadLocalTombstones,
  clearLocalDeletion,
  clearAllLocalTombstones,
  loadUserSyncState,
  saveUserSyncState,
  loadDailySyncUsage,
  recordDailySyncUsage,
  withCrossTabSyncLock,
  summarizeCloudInventory
} from './sync-helpers.js';
import { broadcastTabEvent } from '../../core/tab-sync.js';

const FIRESTORE_DELETE_BATCH_SIZE = 400;
const SYNC_PAGE_CONCURRENCY = 4;
const SYNC_NOTEBOOK_CONCURRENCY = 2;
const SYNC_LIST_CONCURRENCY = 6;

let _syncInFlight = null;

class SyncAbortedError extends Error {
  constructor() {
    super('Sincronizzazione annullata dall’utente');
    this.name = 'SyncAbortedError';
  }
}

function _throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new SyncAbortedError();
  }
}

function _requireSyncSession() {
  if (!isFirestoreReady()) {
    throw new Error('Firebase Firestore non configurato su questa installazione.');
  }
  const user = auth?.currentUser;
  if (!user || user.isAnonymous) {
    throw new Error('Accedi con un account Google per sincronizzare nel cloud.');
  }
  if (!features.canUse('cloud.account')) {
    throw new Error('Attendi l’apertura della tua libreria prima di sincronizzare.');
  }
  const authorized = features.ticket('cloud.sync');
  if (!authorized) {
    throw new Error('Il tuo account deve avere un’email verificata per sincronizzare.');
  }
  return { user, authorized };
}

function _bytesFieldToUint8Array(val) {
  if (!val) return new Uint8Array(0);
  if (val instanceof Uint8Array) return val;
  if (typeof val.toUint8Array === 'function') return val.toUint8Array();
  if (val instanceof ArrayBuffer) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  return new Uint8Array(0);
}

function _generateCopiedNotebookId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'nb_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return `nb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function _listOwnerCollectionDocs(pathSegments, ownerUid, pathLabel, stats) {
  const colRef = collection(db, ...pathSegments);
  const q = query(colRef, where('ownerUid', '==', ownerUid));
  try {
    const snap = await getDocs(q);
    stats.readsApprox += Math.max(1, snap.size);
    const out = [];
    snap.forEach((docSnap) => {
      out.push({ id: docSnap.id, ...docSnap.data() });
    });
    return out;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, pathLabel);
  }
}

async function _commitBatchedDeletes(deleteItems, stats, signal = null) {
  if (!Array.isArray(deleteItems) || deleteItems.length === 0) return;
  const batches = chunkArray(deleteItems, FIRESTORE_DELETE_BATCH_SIZE);
  for (const slice of batches) {
    _throwIfAborted(signal);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.delete(item.ref);
    }
    try {
      await batch.commit();
      if (stats) stats.writesApprox += slice.length;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, slice[0]?.path || '');
    }
  }
}

async function _collectPageChunkDeleteItems(uid, nbId, pageId, stats, signal = null) {
  _throwIfAborted(signal);
  const pathLabel = `users/${uid}/sync_notebooks/${nbId}/pages/${pageId}/chunks`;
  const chunks = await _listOwnerCollectionDocs(
    ['users', uid, 'sync_notebooks', nbId, 'pages', pageId, 'chunks'],
    uid,
    pathLabel,
    stats
  );
  return chunks.map((ch) => ({
    ref: doc(db, 'users', uid, 'sync_notebooks', nbId, 'pages', pageId, 'chunks', ch.id),
    path: `${pathLabel}/${ch.id}`
  }));
}

async function _deleteChunkRange(uid, nbId, pageId, fromIndex, toIndexExclusive, stats, signal = null) {
  const deleteItems = [];
  for (let idx = fromIndex; idx < toIndexExclusive; idx++) {
    deleteItems.push({
      ref: doc(db, 'users', uid, 'sync_notebooks', nbId, 'pages', pageId, 'chunks', String(idx)),
      path: `users/${uid}/sync_notebooks/${nbId}/pages/${pageId}/chunks/${idx}`
    });
  }
  await _commitBatchedDeletes(deleteItems, stats, signal);
}

async function _deleteAllChunksOfPage(uid, nbId, pageId, stats, signal = null) {
  const deleteItems = await _collectPageChunkDeleteItems(uid, nbId, pageId, stats, signal);
  await _commitBatchedDeletes(deleteItems, stats, signal);
}

async function _uploadNotebookToCloud({
  uid,
  notebookId,
  existingCloudNb = null,
  stats,
  onProgress,
  progressPrefix = '',
  signal = null
}) {
  _throwIfAborted(signal);
  const fullNb = await loadNotebookWithPages(notebookId, { ownerUid: uid });
  _throwIfAborted(signal);
  if (!fullNb) {
    return null;
  }

  checkExchange(fullNb);
  checkExchange(existingCloudNb);
  assertCloudSyncPageLimit(fullNb);

  const sanitizedMeta = sanitizeCloudNotebookPayload({
    notebook: fullNb,
    ownerUid: uid,
    deleted: false,
    existingCloud: existingCloudNb
  });

  const pagesPathLabel = `users/${uid}/sync_notebooks/${notebookId}/pages`;
  const existingCloudPages = await _listOwnerCollectionDocs(
    ['users', uid, 'sync_notebooks', notebookId, 'pages'],
    uid,
    pagesPathLabel,
    stats
  );
  _throwIfAborted(signal);
  existingCloudPages.forEach(checkExchange);
  const cloudPageById = new Map(existingCloudPages.map(p => [p.pageId || p.id, p]));

  // Se il quaderno è nuovo in cloud, creiamo prima un documento padre in stato di staging
  // (pageOrder: [], pageCount: 0) affinché le regole Firestore su pages/chunks possano
  // verificarne il proprietario via get(), senza esporre pageOrder finché tutte le pagine
  // non sono state caricate con successo.
  const nbDocRef = doc(db, 'users', uid, 'sync_notebooks', notebookId);
  const nbDocPath = `users/${uid}/sync_notebooks/${notebookId}`;
  let createdStagingParent = false;
  if (!existingCloudNb) {
    try {
      await setDoc(nbDocRef, {
        ...sanitizedMeta,
        pageOrder: [],
        pageCount: 0,
        lastPageIndex: 0,
        clientUpdatedAt: '1970-01-01T00:00:00.000Z',
        lastEditAt: '1970-01-01T00:00:00.000Z',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      createdStagingParent = true;
      stats.writesApprox += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, nbDocPath);
    }
  }

  const pageOrderSet = new Set(sanitizedMeta.pageOrder);
  const pages = Array.isArray(fullNb.pages) ? fullNb.pages : [];
  const activePages = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (p && p.pageId && pageOrderSet.has(p.pageId)) {
      activePages.push({ index: i, page: p });
    }
  }

  const nextPageHashes = {};
  const uploadedNewPageIds = [];
  let completedPages = 0;

  try {
    await runWithConcurrency(
      activePages,
      SYNC_PAGE_CONCURRENCY,
      async ({ page: p }) => {
        _throwIfAborted(signal);
        const pageId = p.pageId;
        const pagePath = `${pagesPathLabel}/${pageId}`;
        const pageRef = doc(db, 'users', uid, 'sync_notebooks', notebookId, 'pages', pageId);

        const packedRes = await compressPageForCloud(p.strokes || [], p.textBoxes || []);
        _throwIfAborted(signal);
        const hash = await sha256Uint8Array(packedRes.compressed);
        _throwIfAborted(signal);
        nextPageHashes[pageId] = hash;

        const existingPage = cloudPageById.get(pageId) || null;
        if (existingPage && !existingPage.deleted && existingPage.hash === hash) {
          stats.skippedPages += 1;
          completedPages += 1;
          return;
        }

        onProgress?.({
          stage: 'upload_page',
          label: `${progressPrefix}Caricamento pagina ${Math.min(activePages.length, completedPages + 1)}/${activePages.length} di "${sanitizedMeta.title}"...`
        });

        if (packedRes.nearLimit) {
          stats.nearLimitPages.push({
            notebookTitle: sanitizedMeta.title,
            pageNumber: activePages.findIndex(item => item.page.pageId === pageId) + 1,
            byteLength: packedRes.totalBytes,
            chunked: packedRes.chunked,
            chunkCount: packedRes.chunkCount
          });
        }

        const clientUpdatedAt = sanitizedMeta.clientUpdatedAt;
        const emptyBytes = Bytes.fromUint8Array(new Uint8Array(0));

        if (packedRes.chunked) {
          // Prima aggiorniamo/creiamo il documento padre della pagina (richiesto da get() delle regole sui chunk)
          if (!existingPage) {
            try {
              await setDoc(pageRef, {
                pageId,
                notebookId,
                ownerUid: uid,
                hash,
                chunked: true,
                chunkCount: packedRes.chunkCount,
                totalBytes: packedRes.totalBytes,
                payload: emptyBytes,
                deleted: false,
                clientUpdatedAt,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
              });
              stats.writesApprox += 1;
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, pagePath);
            }
          } else {
            try {
              await updateDoc(pageRef, {
                hash,
                chunked: true,
                chunkCount: packedRes.chunkCount,
                totalBytes: packedRes.totalBytes,
                payload: emptyBytes,
                deleted: false,
                clientUpdatedAt,
                updatedAt: serverTimestamp()
              });
              stats.writesApprox += 1;
            } catch (err) {
              handleFirestoreError(err, OperationType.UPDATE, pagePath);
            }
          }

          const prevChunkCount = existingPage?.chunked ? (existingPage.chunkCount || 0) : 0;
          await runWithConcurrency(
            packedRes.chunks,
            SYNC_PAGE_CONCURRENCY,
            async (rawChunk, cIdx) => {
              _throwIfAborted(signal);
              const chunkRef = doc(db, 'users', uid, 'sync_notebooks', notebookId, 'pages', pageId, 'chunks', String(cIdx));
              const chunkPath = `${pagePath}/chunks/${cIdx}`;
              const chunkData = Bytes.fromUint8Array(rawChunk);
              try {
                if (cIdx < prevChunkCount) {
                  await updateDoc(chunkRef, {
                    index: cIdx,
                    data: chunkData,
                    updatedAt: serverTimestamp()
                  });
                } else {
                  await setDoc(chunkRef, {
                    index: cIdx,
                    ownerUid: uid,
                    data: chunkData,
                    updatedAt: serverTimestamp()
                  });
                }
                stats.writesApprox += 1;
              } catch (err) {
                handleFirestoreError(err, cIdx < prevChunkCount ? OperationType.UPDATE : OperationType.CREATE, chunkPath);
              }
            },
            { signal, onAbort: () => new SyncAbortedError() }
          );

          if (prevChunkCount > packedRes.chunkCount) {
            await _deleteChunkRange(uid, notebookId, pageId, packedRes.chunkCount, prevChunkCount, stats, signal);
          }
        } else {
          const payloadBytes = Bytes.fromUint8Array(packedRes.compressed);
          if (!existingPage) {
            try {
              await setDoc(pageRef, {
                pageId,
                notebookId,
                ownerUid: uid,
                hash,
                chunked: false,
                chunkCount: 1,
                totalBytes: packedRes.totalBytes,
                payload: payloadBytes,
                deleted: false,
                clientUpdatedAt,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
              });
              stats.writesApprox += 1;
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, pagePath);
            }
          } else {
            try {
              await updateDoc(pageRef, {
                hash,
                chunked: false,
                chunkCount: 1,
                totalBytes: packedRes.totalBytes,
                payload: payloadBytes,
                deleted: false,
                clientUpdatedAt,
                updatedAt: serverTimestamp()
              });
              stats.writesApprox += 1;
            } catch (err) {
              handleFirestoreError(err, OperationType.UPDATE, pagePath);
            }
          }

          if (existingPage?.chunked || (existingPage?.chunkCount || 0) > 1) {
            await _deleteAllChunksOfPage(uid, notebookId, pageId, stats, signal);
          }
        }

        if (!existingPage) {
          uploadedNewPageIds.push(pageId);
        }
        completedPages += 1;
        stats.uploadedPages += 1;
        stats.bytesUploaded += packedRes.totalBytes;
      },
      { signal, onAbort: () => new SyncAbortedError() }
    );

    // Finalizza i metadati del quaderno (pageOrder/pageCount reali) solo dopo che
    // tutte le pagine attive e relativi chunk sono stati caricati con successo.
    _throwIfAborted(signal);
    try {
      await updateDoc(nbDocRef, {
        title: sanitizedMeta.title,
        coverColor: sanitizedMeta.coverColor,
        pattern: sanitizedMeta.pattern,
        folderId: sanitizedMeta.folderId,
        isFavorite: sanitizedMeta.isFavorite,
        pageOrder: sanitizedMeta.pageOrder,
        pageCount: sanitizedMeta.pageCount,
        lastPageIndex: sanitizedMeta.lastPageIndex,
        toolbarSettings: sanitizedMeta.toolbarSettings,
        deleted: false,
        clientCreatedAt: sanitizedMeta.clientCreatedAt,
        clientUpdatedAt: sanitizedMeta.clientUpdatedAt,
        lastEditAt: sanitizedMeta.lastEditAt,
        updatedAt: serverTimestamp()
      });
      stats.writesApprox += 1;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, nbDocPath);
    }
  } catch (uploadErr) {
    if (createdStagingParent && auth?.currentUser?.uid === uid) {
      try {
        const chunkDeleteArrays = await runWithConcurrency(
          uploadedNewPageIds,
          SYNC_LIST_CONCURRENCY,
          (pid) => _collectPageChunkDeleteItems(uid, notebookId, pid, null).catch(() => []),
          {}
        );
        const rollbackDeletes = chunkDeleteArrays.flat();
        for (const pid of uploadedNewPageIds) {
          rollbackDeletes.push({
            ref: doc(db, 'users', uid, 'sync_notebooks', notebookId, 'pages', pid),
            path: `${pagesPathLabel}/${pid}`
          });
        }
        rollbackDeletes.push({ ref: nbDocRef, path: nbDocPath });
        await _commitBatchedDeletes(rollbackDeletes, null).catch(() => {});
      } catch {}
    }
    throw uploadErr;
  }

  // Solo dopo aver aggiornato pageOrder sul documento padre eliminiamo le pagine obsolete in batch (best-effort)
  const obsoletePages = [];
  for (const [oldPid, oldPage] of cloudPageById.entries()) {
    if (!pageOrderSet.has(oldPid)) {
      obsoletePages.push({ oldPid, oldPage });
    }
  }
  if (obsoletePages.length > 0) {
    try {
      const obsoleteChunked = obsoletePages.filter(o => o.oldPage.chunked || (o.oldPage.chunkCount || 0) > 1);
      const chunkDeleteArrays = await runWithConcurrency(
        obsoleteChunked,
        SYNC_LIST_CONCURRENCY,
        ({ oldPid }) => _collectPageChunkDeleteItems(uid, notebookId, oldPid, stats, signal),
        { signal, onAbort: () => new SyncAbortedError() }
      );
      const allObsoleteDeletes = chunkDeleteArrays.flat();
      for (const { oldPid } of obsoletePages) {
        allObsoleteDeletes.push({
          ref: doc(db, 'users', uid, 'sync_notebooks', notebookId, 'pages', oldPid),
          path: `${pagesPathLabel}/${oldPid}`
        });
      }
      await _commitBatchedDeletes(allObsoleteDeletes, stats, signal);
    } catch (cleanupErr) {
      if (cleanupErr instanceof SyncAbortedError) throw cleanupErr;
      console.warn('[sync-cloud] cleanup removed pages skipped:', cleanupErr);
    }
  }

  stats.uploadedNotebooks += 1;
  clearLocalDeletion('notebooks', notebookId, uid);

  return {
    localUpdatedMs: parseSyncTimestampMs(fullNb.updatedAt || fullNb.lastEditAt || fullNb.createdAt),
    cloudServerUpdatedMs: existingCloudNb ? 0 : 0,
    uploadedClientUpdatedAt: sanitizedMeta.clientUpdatedAt,
    localMetaSignature: computeNotebookMetaSignature(fullNb),
    cloudMetaSignature: computeNotebookMetaSignature(sanitizedMeta),
    pageHashes: nextPageHashes
  };
}

async function _downloadNotebookFromCloud({
  uid,
  cloudNb,
  prevSyncEntry = null,
  forceDownloadPages = false,
  stats,
  onProgress,
  progressPrefix = '',
  signal = null
}) {
  _throwIfAborted(signal);
  const nbId = cloudNb.id;
  checkExchange(cloudNb);
  const pagesPathLabel = `users/${uid}/sync_notebooks/${nbId}/pages`;
  const cloudPages = await _listOwnerCollectionDocs(
    ['users', uid, 'sync_notebooks', nbId, 'pages'],
    uid,
    pagesPathLabel,
    stats
  );
  _throwIfAborted(signal);
  cloudPages.forEach(checkExchange);
  const cloudPageMap = new Map(cloudPages.map(p => [p.pageId || p.id, p]));

  const existingLocal = await loadNotebookWithPages(nbId, { ownerUid: uid });
  checkExchange(existingLocal);
  const localPageMap = new Map();
  if (existingLocal && Array.isArray(existingLocal.pages)) {
    for (const lp of existingLocal.pages) {
      if (lp && lp.pageId) localPageMap.set(lp.pageId, lp);
    }
  }

  const prevHashes = prevSyncEntry?.pageHashes || {};
  const orderedIds = sanitizePageOrder(cloudNb.pageOrder);
  const downloadedPages = new Array(orderedIds.length);
  const nextPageHashes = {};
  let completedPages = 0;

  await runWithConcurrency(
    orderedIds,
    SYNC_PAGE_CONCURRENCY,
    async (pid, idx) => {
      _throwIfAborted(signal);
      const cp = cloudPageMap.get(pid);
      if (!cp || cp.deleted) {
        throw new Error(
          `Sincronizzazione cloud incompleta per "${cloudNb.title || nbId}": pagina ${idx + 1} (${pid}) mancante nel cloud. Riprova a sincronizzare dal dispositivo di origine.`
        );
      }

      if (!forceDownloadPages && cp.hash && prevHashes[pid] === cp.hash && localPageMap.has(pid)) {
        const reused = localPageMap.get(pid);
        downloadedPages[idx] = {
          pageId: pid,
          strokes: reused.strokes || [],
          textBoxes: Array.isArray(reused.textBoxes) ? reused.textBoxes : []
        };
        nextPageHashes[pid] = cp.hash;
        stats.skippedPages += 1;
        completedPages += 1;
        return;
      }

      onProgress?.({
        stage: 'download_page',
        label: `${progressPrefix}Scaricamento pagina ${Math.min(orderedIds.length, completedPages + 1)}/${orderedIds.length} di "${cloudNb.title}"...`
      });

      let compressedBytes;
      if (cp.chunked) {
        const chunksPathLabel = `${pagesPathLabel}/${pid}/chunks`;
        const rawChunks = await _listOwnerCollectionDocs(
          ['users', uid, 'sync_notebooks', nbId, 'pages', pid, 'chunks'],
          uid,
          chunksPathLabel,
          stats
        );
        _throwIfAborted(signal);
        compressedBytes = reassembleCompressedPageFromChunks(rawChunks);
      } else {
        compressedBytes = _bytesFieldToUint8Array(cp.payload);
      }

      stats.bytesDownloaded += compressedBytes.byteLength;
      stats.downloadedPages += 1;

      const bundle = compressedBytes.byteLength > 0
        ? await decompressPageBundle(compressedBytes)
        : { strokes: [], textBoxes: [] };

      downloadedPages[idx] = {
        pageId: pid,
        strokes: Array.isArray(bundle.strokes) ? bundle.strokes : [],
        textBoxes: Array.isArray(bundle.textBoxes) ? bundle.textBoxes : []
      };
      if (cp.hash) nextPageHashes[pid] = cp.hash;
      completedPages += 1;
    },
    { signal, onAbort: () => new SyncAbortedError() }
  );

  if (downloadedPages.length === 0) {
    const fallbackPid = generatePageId();
    downloadedPages.push({ pageId: fallbackPid, strokes: [], textBoxes: [] });
  }

  const finalPageOrder = downloadedPages.map(p => p.pageId);
  const nowIso = new Date().toISOString();
  const updatedIso = cloudNb.clientUpdatedAt || nowIso;
  const createdIso = cloudNb.clientCreatedAt || updatedIso;
  const lastEditIso = cloudNb.lastEditAt || updatedIso;

  const localRecord = {
    id: nbId,
    ownerUid: uid,
    title: cloudNb.title || 'Quaderno senza titolo',
    coverColor: cloudNb.coverColor || '#4f46e5',
    pattern: cloudNb.pattern || 'ruled',
    folderId: cloudNb.folderId || null,
    isFavorite: !!cloudNb.isFavorite,
    createdAt: createdIso,
    updatedAt: updatedIso,
    lastEditAt: lastEditIso,
    toolbarSettings: sanitizeToolbarSettingsForCloud(cloudNb.toolbarSettings),
    pageOrder: finalPageOrder,
    pageCount: downloadedPages.length,
    lastPageIndex: Math.max(0, Math.min(downloadedPages.length - 1, Number(cloudNb.lastPageIndex) || 0)),
    pages: downloadedPages
  };

  _throwIfAborted(signal);
  await saveNotebookToDB(localRecord, finalPageOrder, {
    fromExchange: true,
    ownerUid: uid,
    preserveUpdatedAt: true,
    preserveLastEditAt: true,
    replaceAllPages: true,
    saveOrder: true
  });

  stats.downloadedNotebooks += 1;

  return {
    localUpdatedMs: parseSyncTimestampMs(localRecord.updatedAt || localRecord.lastEditAt),
    cloudServerUpdatedMs: parseSyncTimestampMs(cloudNb.updatedAt || cloudNb.clientUpdatedAt),
    localMetaSignature: computeNotebookMetaSignature(localRecord),
    cloudMetaSignature: computeNotebookMetaSignature(cloudNb),
    pageHashes: nextPageHashes
  };
}

async function _duplicateLocalNotebookForConflict(uid, nbId, existingTitlesSet, signal) {
  const fullNb = await loadNotebookWithPages(nbId, { ownerUid: uid });
  _throwIfAborted(signal);
  if (!fullNb) return null;

  const baseTitle = (fullNb.title || 'Quaderno').trim() || 'Quaderno';
  let candidate = `${baseTitle} (Copia locale)`;
  let counter = 2;
  while (existingTitlesSet.has(candidate.toLowerCase())) {
    candidate = `${baseTitle} (Copia locale ${counter++})`;
  }
  existingTitlesSet.add(candidate.toLowerCase());

  const nowIso = new Date().toISOString();

  const copyNb = {
    ...fullNb,
    id: _generateCopiedNotebookId(),
    ownerUid: uid,
    title: candidate,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastEditAt: fullNb.lastEditAt || nowIso,
    ...rekeyNotebookPages(fullNb)
  };

  await saveNotebookToDB(copyNb, copyNb.pageOrder, {
    ownerUid: uid,
    preserveLastEditAt: true,
    replaceAllPages: false,
    saveOrder: true
  });

  return copyNb;
}

async function _markNotebookDeletedInCloud({
  uid,
  notebookId,
  existingCloudNb,
  tombstoneMs,
  stats,
  signal = null
}) {
  _throwIfAborted(signal);
  const pagesPathLabel = `users/${uid}/sync_notebooks/${notebookId}/pages`;
  const cloudPages = await _listOwnerCollectionDocs(
    ['users', uid, 'sync_notebooks', notebookId, 'pages'],
    uid,
    pagesPathLabel,
    stats
  );
  _throwIfAborted(signal);

  checkExchange(existingCloudNb);
  cloudPages.forEach(checkExchange);
  const chunkedPages = cloudPages.filter(cp => cp.chunked || (cp.chunkCount || 0) > 1);
  const chunkDeleteArrays = await runWithConcurrency(
    chunkedPages,
    SYNC_LIST_CONCURRENCY,
    (cp) => _collectPageChunkDeleteItems(uid, notebookId, cp.pageId || cp.id, stats, signal),
    { signal, onAbort: () => new SyncAbortedError() }
  );

  const allDeleteItems = chunkDeleteArrays.flat();
  for (const cp of cloudPages) {
    const pid = cp.pageId || cp.id;
    allDeleteItems.push({
      ref: doc(db, 'users', uid, 'sync_notebooks', notebookId, 'pages', pid),
      path: `${pagesPathLabel}/${pid}`
    });
  }

  await _commitBatchedDeletes(allDeleteItems, stats, signal);
  _throwIfAborted(signal);

  const tombstonePayload = sanitizeCloudNotebookPayload({
    notebookId,
    ownerUid: uid,
    deleted: true,
    existingCloud: existingCloudNb,
    deletedAtMs: tombstoneMs
  });

  const nbRef = doc(db, 'users', uid, 'sync_notebooks', notebookId);
  const nbPath = `users/${uid}/sync_notebooks/${notebookId}`;
  try {
    await updateDoc(nbRef, {
      pageOrder: [],
      pageCount: 0,
      lastPageIndex: 0,
      deleted: true,
      clientUpdatedAt: tombstonePayload.clientUpdatedAt,
      lastEditAt: tombstonePayload.lastEditAt,
      updatedAt: serverTimestamp()
    });
    stats.writesApprox += 1;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, nbPath);
  }

  clearLocalDeletion('notebooks', notebookId, uid);
  stats.deletedCloud += 1;
}

/**
 * Restituisce un riepilogo 100% locale dello stato sync e dei consumi odierni
 * (ZERO chiamate a Firestore).
 */
export async function getManualSyncOverview(uid = auth?.currentUser?.uid) {
  const ownerUid = uid || null;
  const [folders, notebooks] = await Promise.all([
    loadAllFoldersFromDB({ ownerUid }),
    loadAllNotebooksFromDB({ ownerUid })
  ]);
  const tombstones = loadLocalTombstones(uid);
  const syncState = uid
    ? loadUserSyncState(uid)
    : { lastSyncAt: null, cloudNotebooksCount: null, cloudFoldersCount: null, folders: {}, notebooks: {} };
  const dailyUsage = uid ? loadDailySyncUsage(uid) : loadDailySyncUsage('');

  return {
    localFoldersCount: folders.length,
    localNotebooksCount: notebooks.length,
    pendingTombstonesCount:
      Object.keys(tombstones.folders).length + Object.keys(tombstones.notebooks).length,
    lastSyncAt: syncState.lastSyncAt,
    cloudNotebooksCount: syncState.cloudNotebooksCount ?? null,
    cloudFoldersCount: syncState.cloudFoldersCount ?? null,
    dailyUsage
  };
}

/**
 * Controlla rapidamente i soli metadati presenti su Firestore (cartelle e quaderni,
 * ZERO download di pagine o chunk) per mostrare se esiste già una copia cloud
 * quando l'utente accede da un nuovo dispositivo.
 */
export async function peekCloudSyncInventory() {
  const { user, authorized } = _requireSyncSession();
  const uid = user.uid;
  const stats = { readsApprox: 0, writesApprox: 0 };

  const [cloudFolders, cloudNotebooks] = await Promise.all([
    _listOwnerCollectionDocs(['users', uid, 'sync_folders'], uid, `users/${uid}/sync_folders`, stats),
    _listOwnerCollectionDocs(['users', uid, 'sync_notebooks'], uid, `users/${uid}/sync_notebooks`, stats)
  ]);

  if (!authorized()) throw new Error('Account cambiato. Riapri la sincronizzazione.');
  const summary = summarizeCloudInventory(cloudFolders, cloudNotebooks);
  try {
    const prevState = loadUserSyncState(uid);
    saveUserSyncState(uid, {
      ...prevState,
      cloudNotebooksCount: summary.activeNotebooksCount,
      cloudFoldersCount: summary.activeFoldersCount
    });
  } catch (err) {
    console.warn('[sync-cloud] unable to persist peeked cloud counts:', err);
  }

  return summary;
}

/**
 * Esegue la sincronizzazione manuale completa con Firestore.
 * Non avvia alcun listener né sincronizzazione automatica.
 *
 * @param {object} [opts]
 * @param {'bidirectional'|'pull_cloud'} [opts.mode]
 * @param {(progress: {stage: string, label: string, done?: number, total?: number}) => void} [opts.onProgress]
 * @param {(conflicts: Array<object>) => Promise<Record<string, 'keep_local'|'use_cloud'|'keep_both'|'skip'>>} [opts.onConflicts]
 */
export async function runManualCloudSync({
  mode = SYNC_MODE_BIDIRECTIONAL,
  onProgress,
  onConflicts,
  signal: cancelSignal = null
} = {}) {
  if (_syncInFlight) {
    throw new Error('Sincronizzazione già in corso');
  }

  const syncMode = mode === SYNC_MODE_PULL_CLOUD ? SYNC_MODE_PULL_CLOUD : SYNC_MODE_BIDIRECTIONAL;

  // Legare l'operazione alla sessione del clic, non a quella che otterrà il lock.
  const { user, authorized } = _requireSyncSession();
  const signal = {
    get aborted() { return cancelSignal?.aborted || !authorized(); }
  };
  const run = withCrossTabSyncLock(async () => {
    const uid = user.uid;

    const stats = {
      mode: syncMode,
      uploadedFolders: 0,
      downloadedFolders: 0,
      uploadedNotebooks: 0,
      downloadedNotebooks: 0,
      uploadedPages: 0,
      downloadedPages: 0,
      skippedPages: 0,
      deletedCloud: 0,
      deletedLocal: 0,
      bytesUploaded: 0,
      bytesDownloaded: 0,
      readsApprox: 0,
      writesApprox: 0,
      nearLimitPages: [],
      updatedOpenNotebook: false,
      deletedOpenNotebook: false,
      openNotebookId: getCurrentNotebook()?.id || null,
      abortedByUser: false
    };

    let nextSyncState = null;
    let syncSucceeded = false;

    try {
      _throwIfAborted(signal);
      onProgress?.({ stage: 'prepare', label: 'Salvataggio modifiche locali e verifica account...' });
      if (getCurrentNotebook()) {
        await forceSave();
      }
      _throwIfAborted(signal);

      await ensureUserProfile(user);
      _throwIfAborted(signal);

      onProgress?.({ stage: 'fetch', label: 'Controllo stato cloud su Firestore...' });
      const [localFolders, localNotebooks, cloudFolders, cloudNotebooks] = await Promise.all([
        loadAllFoldersFromDB({ ownerUid: uid }),
        loadAllNotebooksFromDB({ ownerUid: uid, forSync: true }),
        _listOwnerCollectionDocs(['users', uid, 'sync_folders'], uid, `users/${uid}/sync_folders`, stats),
        _listOwnerCollectionDocs(['users', uid, 'sync_notebooks'], uid, `users/${uid}/sync_notebooks`, stats)
      ]);
      _throwIfAborted(signal);

      const tombstones = loadLocalTombstones(uid);
      const prevSyncState = loadUserSyncState(uid);
      nextSyncState = {
        ...prevSyncState,
        folders: { ...(prevSyncState.folders || {}) },
        notebooks: { ...(prevSyncState.notebooks || {}) }
      };

      const folderActions = reconcileSyncSets({
        localItems: localFolders,
        cloudItems: cloudFolders,
        localTombstones: tombstones.folders,
        lastSyncMap: prevSyncState.folders || {},
        mode: syncMode,
        getLocalSignature: computeFolderMetaSignature,
        getCloudSignature: computeFolderMetaSignature
      });

      const protectedIds = protectedSyncIds(localNotebooks, cloudNotebooks);
      stats.excludedNotebooks = [...new Map([...cloudNotebooks, ...localNotebooks]
        .filter(nb => protectedIds.has(nb.id))
        .map(nb => [nb.id, nb.title || 'Quaderno senza titolo'])).values()];
      stats.requiresUpdate = [...protectedIds.values()].some(error => error.requiresUpdate);
      const notebookActions = reconcileSyncSets({
        excludedIds: protectedIds,
        localItems: localNotebooks,
        cloudItems: cloudNotebooks,
        localTombstones: tombstones.notebooks,
        lastSyncMap: prevSyncState.notebooks || {},
        mode: syncMode,
        getLocalSignature: computeNotebookMetaSignature,
        getCloudSignature: computeNotebookMetaSignature
      });

      // Raccoglie eventuali conflitti (cartelle + quaderni) e chiede una sola volta all'utente
      const conflictItems = [];
      for (const act of folderActions) {
        if (act.action === 'conflict') {
          conflictItems.push({ kind: 'folder', ...act });
        }
      }
      for (const act of notebookActions) {
        if (act.action === 'conflict') {
          conflictItems.push({ kind: 'notebook', ...act });
        }
      }

      let conflictChoices = {};
      if (conflictItems.length > 0) {
        if (typeof onConflicts === 'function') {
          const resolved = await onConflicts(conflictItems);
          if (!resolved || signal?.aborted) {
            stats.abortedByUser = true;
            return stats;
          }
          conflictChoices = resolved;
        } else {
          for (const c of conflictItems) {
            conflictChoices[`${c.kind}:${c.id}`] = 'keep_local';
          }
        }
      }

      // Applica scelte sui conflitti alle liste azioni
      const applyConflictChoice = (act, kind) => {
        if (act.action !== 'conflict') return act;
        const choice = conflictChoices[`${kind}:${act.id}`] || 'skip';
        if (choice === 'keep_local') {
          if (!act.local && act.tombstoneMs) {
            return { ...act, action: 'delete_cloud' };
          }
          return { ...act, action: 'upload' };
        }
        if (choice === 'use_cloud') {
          if (act.cloud?.deleted) {
            return { ...act, action: 'delete_local' };
          }
          return { ...act, action: 'download' };
        }
        if (choice === 'keep_both' && kind === 'notebook' && act.local && act.cloud && !act.cloud.deleted) {
          return { ...act, action: 'keep_both_download' };
        }
        return { ...act, action: 'skip' };
      };

      const resolvedFolderActions = folderActions.map(a => applyConflictChoice(a, 'folder'));
      const resolvedNotebookActions = notebookActions.map(a => applyConflictChoice(a, 'notebook'));

      // 1. Cartelle (prima download/upload in ordine genitori -> figli)
      const folderDownloads = sortFoldersParentFirst(
        resolvedFolderActions.filter(a => a.action === 'download').map(a => a.cloud)
      );
      const folderUploads = sortFoldersParentFirst(
        resolvedFolderActions.filter(a => a.action === 'upload').map(a => a.local)
      );
      const cloudFolderById = new Map(cloudFolders.map(f => [f.id, f]));

      if (folderDownloads.length > 0 || folderUploads.length > 0) {
        onProgress?.({ stage: 'folders', label: 'Allineamento raccolte e cartelle...' });
      }

      for (const cf of folderDownloads) {
        _throwIfAborted(signal);
        const localRec = { ...cloudFolderToLocalRecord(cf), ownerUid: uid };
        await saveFolderToDB(localRec, { preserveUpdatedAt: true, ownerUid: uid });
        clearLocalDeletion('folders', cf.id, uid);
        nextSyncState.folders[cf.id] = {
          localUpdatedMs: parseSyncTimestampMs(localRec.updatedAt),
          cloudServerUpdatedMs: parseSyncTimestampMs(cf.updatedAt || cf.clientUpdatedAt),
          localMetaSignature: computeFolderMetaSignature(localRec),
          cloudMetaSignature: computeFolderMetaSignature(cf)
        };
        stats.downloadedFolders += 1;
      }

      await runWithConcurrency(
        folderUploads,
        SYNC_PAGE_CONCURRENCY,
        async (lf) => {
          _throwIfAborted(signal);
          const existingCloud = cloudFolderById.get(lf.id) || null;
          const payload = sanitizeCloudFolderPayload({
            folder: lf,
            ownerUid: uid,
            deleted: false,
            existingCloud
          });
          const fRef = doc(db, 'users', uid, 'sync_folders', lf.id);
          const fPath = `users/${uid}/sync_folders/${lf.id}`;
          try {
            if (!existingCloud) {
              await setDoc(fRef, {
                ...payload,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
              });
            } else {
              await updateDoc(fRef, {
                name: payload.name,
                parentId: payload.parentId,
                color: payload.color,
                deleted: false,
                clientCreatedAt: payload.clientCreatedAt,
                clientUpdatedAt: payload.clientUpdatedAt,
                updatedAt: serverTimestamp()
              });
            }
            stats.writesApprox += 1;
          } catch (err) {
            handleFirestoreError(err, existingCloud ? OperationType.UPDATE : OperationType.CREATE, fPath);
          }
          clearLocalDeletion('folders', lf.id, uid);
          nextSyncState.folders[lf.id] = {
            localUpdatedMs: parseSyncTimestampMs(lf.updatedAt || lf.createdAt),
            cloudServerUpdatedMs: 0,
            uploadedClientUpdatedAt: payload.clientUpdatedAt,
            localMetaSignature: computeFolderMetaSignature(lf),
            cloudMetaSignature: computeFolderMetaSignature(payload)
          };
          stats.uploadedFolders += 1;
        },
        { signal, onAbort: () => new SyncAbortedError() }
      );

      const folderIdsToDeleteLocal = [];
      const folderCloudDeletes = [];
      for (const act of resolvedFolderActions) {
        _throwIfAborted(signal);
        if (act.action === 'delete_cloud' && act.cloud) {
          folderCloudDeletes.push(act);
        } else if (act.action === 'delete_local') {
          folderIdsToDeleteLocal.push(act.id);
          delete nextSyncState.folders[act.id];
        } else if (act.action === 'noop') {
          if (act.clearTombstone) clearLocalDeletion('folders', act.id, uid);
          if (act.local && act.cloud && !act.cloud.deleted) {
            nextSyncState.folders[act.id] = {
              localUpdatedMs: parseSyncTimestampMs(act.local.updatedAt || act.local.createdAt),
              cloudServerUpdatedMs: parseSyncTimestampMs(act.cloud.updatedAt || act.cloud.clientUpdatedAt),
              localMetaSignature: computeFolderMetaSignature(act.local),
              cloudMetaSignature: computeFolderMetaSignature(act.cloud)
            };
          } else if (act.cloud?.deleted) {
            delete nextSyncState.folders[act.id];
          }
        }
      }

      if (folderCloudDeletes.length > 0) {
        await runWithConcurrency(
          folderCloudDeletes,
          SYNC_PAGE_CONCURRENCY,
          async (act) => {
            _throwIfAborted(signal);
            const payload = sanitizeCloudFolderPayload({
              folderId: act.id,
              ownerUid: uid,
              deleted: true,
              existingCloud: act.cloud,
              deletedAtMs: act.tombstoneMs
            });
            const fRef = doc(db, 'users', uid, 'sync_folders', act.id);
            const fPath = `users/${uid}/sync_folders/${act.id}`;
            try {
              await updateDoc(fRef, {
                deleted: true,
                clientUpdatedAt: payload.clientUpdatedAt,
                updatedAt: serverTimestamp()
              });
              stats.writesApprox += 1;
            } catch (err) {
              handleFirestoreError(err, OperationType.UPDATE, fPath);
            }
            clearLocalDeletion('folders', act.id, uid);
            delete nextSyncState.folders[act.id];
            stats.deletedCloud += 1;
          },
          { signal, onAbort: () => new SyncAbortedError() }
        );
      }

      if (folderIdsToDeleteLocal.length > 0) {
        _throwIfAborted(signal);
        await deleteLibraryItemsFromDB({
          folderIds: folderIdsToDeleteLocal,
          deleteFolderContents: false,
          fromCloudSync: true,
          ownerUid: uid
        });
        stats.deletedLocal += folderIdsToDeleteLocal.length;
      }

      _throwIfAborted(signal);
      // 2. Quaderni
      const existingTitlesSet = new Set(
        localNotebooks.map(n => String(n?.title || '').trim().toLowerCase()).filter(Boolean)
      );
      const nbWorkQueue = [];
      for (const act of resolvedNotebookActions) {
        if (act.action === 'noop') {
          if (act.clearTombstone) clearLocalDeletion('notebooks', act.id, uid);
          if (act.local && act.cloud && !act.cloud.deleted) {
            nextSyncState.notebooks[act.id] = {
              localUpdatedMs: parseSyncTimestampMs(act.local.updatedAt || act.local.lastEditAt || act.local.createdAt),
              cloudServerUpdatedMs: parseSyncTimestampMs(act.cloud.updatedAt || act.cloud.clientUpdatedAt),
              localMetaSignature: computeNotebookMetaSignature(act.local),
              cloudMetaSignature: computeNotebookMetaSignature(act.cloud),
              pageHashes: prevSyncState.notebooks?.[act.id]?.pageHashes || {}
            };
          } else if (act.cloud?.deleted) {
            delete nextSyncState.notebooks[act.id];
          }
          continue;
        }
        if (act.action === 'skip') continue;
        nbWorkQueue.push(act);
      }

      let startedNbSteps = 0;

      await runWithConcurrency(
        nbWorkQueue,
        SYNC_NOTEBOOK_CONCURRENCY,
        async (act) => {
          _throwIfAborted(signal);
          const stepNum = ++startedNbSteps;
          const prefix = nbWorkQueue.length > 1 ? `[${stepNum}/${nbWorkQueue.length}] ` : '';

          if (act.action === 'upload') {
            onProgress?.({
              stage: 'upload_nb',
              done: stepNum - 1,
              total: nbWorkQueue.length,
              label: `${prefix}Caricamento "${act.local?.title || 'Quaderno'}"...`
            });
            const entry = await _uploadNotebookToCloud({
              uid,
              notebookId: act.id,
              existingCloudNb: act.cloud || null,
              stats,
              onProgress,
              progressPrefix: prefix,
              signal
            });
            if (entry) nextSyncState.notebooks[act.id] = entry;
          } else if (act.action === 'download' || act.action === 'keep_both_download') {
            if (act.action === 'keep_both_download') {
              onProgress?.({
                stage: 'duplicate',
                label: `${prefix}Salvataggio copia locale di "${act.local?.title || 'Quaderno'}"...`
              });
              const duplicated = await _duplicateLocalNotebookForConflict(uid, act.id, existingTitlesSet, signal);
              if (duplicated) {
                const dupEntry = await _uploadNotebookToCloud({
                  uid,
                  notebookId: duplicated.id,
                  existingCloudNb: null,
                  stats,
                  onProgress,
                  progressPrefix: prefix,
                  signal
                });
                if (dupEntry) nextSyncState.notebooks[duplicated.id] = dupEntry;
              }
            }

            onProgress?.({
              stage: 'download_nb',
              done: stepNum - 1,
              total: nbWorkQueue.length,
              label: `${prefix}Scaricamento "${act.cloud?.title || 'Quaderno'}"...`
            });
            const entry = await _downloadNotebookFromCloud({
              uid,
              cloudNb: act.cloud,
              prevSyncEntry: prevSyncState.notebooks?.[act.id] || null,
              forceDownloadPages: syncMode === SYNC_MODE_PULL_CLOUD || act.reason === 'pull_cloud_overwrite',
              stats,
              onProgress,
              progressPrefix: prefix,
              signal
            });
            if (act.clearTombstone) {
              clearLocalDeletion('notebooks', act.id, uid);
            }
            nextSyncState.notebooks[act.id] = entry;
            if (stats.openNotebookId && stats.openNotebookId === act.id) {
              stats.updatedOpenNotebook = true;
            }
          } else if (act.action === 'delete_cloud' && act.cloud) {
            onProgress?.({
              stage: 'delete_cloud',
              done: stepNum - 1,
              total: nbWorkQueue.length,
              label: `${prefix}Rimozione dal cloud "${act.cloud?.title || 'Quaderno'}"...`
            });
            await _markNotebookDeletedInCloud({
              uid,
              notebookId: act.id,
              existingCloudNb: act.cloud,
              tombstoneMs: act.tombstoneMs,
              stats,
              signal
            });
            delete nextSyncState.notebooks[act.id];
          } else if (act.action === 'delete_local') {
            onProgress?.({
              stage: 'delete_local',
              done: stepNum - 1,
              total: nbWorkQueue.length,
              label: `${prefix}Rimozione locale "${act.local?.title || 'Quaderno'}"...`
            });
            await deleteNotebookFromDB(act.id, { fromCloudSync: true, ownerUid: uid });
            delete nextSyncState.notebooks[act.id];
            stats.deletedLocal += 1;
            if (stats.openNotebookId && stats.openNotebookId === act.id) {
              stats.deletedOpenNotebook = true;
            }
          }
        },
        { signal, onAbort: () => new SyncAbortedError() }
      );

      _throwIfAborted(signal);
      if (syncMode === SYNC_MODE_PULL_CLOUD) {
        clearAllLocalTombstones(uid, null, protectedIds);
      }

      syncSucceeded = true;
      onProgress?.({ stage: 'done', label: protectedIds.size
        ? 'Sincronizzazione parziale: alcuni quaderni sono esclusi.' : 'Sincronizzazione completata!' });
      return stats;
    } catch (err) {
      if (err instanceof SyncAbortedError) {
        stats.abortedByUser = true;
        return stats;
      }
      throw err;
    } finally {
      const hasPartialMutations = (
        stats.uploadedFolders +
        stats.downloadedFolders +
        stats.uploadedNotebooks +
        stats.downloadedNotebooks +
        stats.deletedCloud +
        stats.deletedLocal
      ) > 0;

      if (uid && nextSyncState && (syncSucceeded || hasPartialMutations)) {
        if (syncSucceeded && !stats.excludedNotebooks?.length) {
          nextSyncState.lastSyncAt = new Date().toISOString();
          nextSyncState.cloudNotebooksCount = Object.keys(nextSyncState.notebooks || {}).length;
          nextSyncState.cloudFoldersCount = Object.keys(nextSyncState.folders || {}).length;
        }
        try {
          saveUserSyncState(uid, nextSyncState);
        } catch (err) {
          console.warn('[sync-cloud] unable to persist syncState:', err);
        }
      }

      if (
        uid &&
        (syncSucceeded || stats.readsApprox > 0 || stats.writesApprox > 0 || stats.bytesUploaded > 0 || stats.bytesDownloaded > 0)
      ) {
        try {
          recordDailySyncUsage(uid, {
            syncCount: syncSucceeded ? 1 : 0,
            bytesUploaded: stats.bytesUploaded,
            bytesDownloaded: stats.bytesDownloaded,
            readsApprox: stats.readsApprox,
            writesApprox: stats.writesApprox
          });
        } catch (err) {
          console.warn('[sync-cloud] unable to record daily usage:', err);
        }
      }

      if (syncSucceeded || hasPartialMutations) {
        broadcastTabEvent('cloud:sync-completed', {
          ownerUid: uid,
          updatedOpenNotebook: stats.updatedOpenNotebook,
          deletedOpenNotebook: stats.deletedOpenNotebook,
          openNotebookId: stats.openNotebookId,
          partial: !syncSucceeded || !!stats.excludedNotebooks?.length
        });
      }
    }
  });

  _syncInFlight = run;
  try {
    return await run;
  } finally {
    if (_syncInFlight === run) {
      _syncInFlight = null;
    }
  }
}

export function isCloudSyncRunning() {
  return Boolean(_syncInFlight);
}
