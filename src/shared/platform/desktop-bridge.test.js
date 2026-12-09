import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTauriRuntime,
  normalizeExportBytes,
  resolveExportDialogFilters,
  saveExportFile,
  resolvePublicAppBaseUrl,
  isValidLoopbackPort,
  isValidOAuthState,
  generateOAuthState,
  isDesktopAuthBridgeRequest,
  parseDesktopAuthBridgeParams,
  buildDesktopAuthBridgeUrl,
  cancelActiveDesktopOAuth,
  hasActiveDesktopOAuth,
  runDesktopGoogleOAuth
} from './desktop-bridge.js';

describe('desktop-bridge platform helpers', () => {
  it('detects Tauri v2 runtime safely', () => {
    assert.equal(isTauriRuntime(null), false);
    assert.equal(isTauriRuntime({}), false);
    assert.equal(isTauriRuntime({ __TAURI_INTERNALS__: { invoke() {} } }), true);
    assert.equal(isTauriRuntime({ __TAURI__: { core: { invoke() {} } } }), true);
  });

  it('resolves export dialog filters from extensions or filename', () => {
    assert.deepEqual(resolveExportDialogFilters('Appunti.pdf'), {
      filterName: 'Documento PDF',
      extensions: ['pdf']
    });
    assert.deepEqual(resolveExportDialogFilters('inknote_backup_2026-12-04.inknote'), {
      filterName: 'Backup InkNote Studio',
      extensions: ['inknote']
    });
    assert.deepEqual(
      resolveExportDialogFilters('custom.bin', { filterName: 'Custom', extensions: ['.BIN'] }),
      { filterName: 'Custom', extensions: ['bin'] }
    );
  });

  it('normalizes string, Uint8Array, ArrayBuffer, and Blob to Uint8Array', async () => {
    assert.deepEqual(await normalizeExportBytes(new Uint8Array([1, 2, 3])), new Uint8Array([1, 2, 3]));
    assert.deepEqual(await normalizeExportBytes(new Uint8Array([4, 5]).buffer), new Uint8Array([4, 5]));
    assert.deepEqual(await normalizeExportBytes('ok'), new TextEncoder().encode('ok'));
    const blob = new Blob([new Uint8Array([7, 8, 9])]);
    assert.deepEqual(await normalizeExportBytes(blob), new Uint8Array([7, 8, 9]));
  });

  it('uses native save dialog + write_file command in Tauri and handles cancellation cleanly', async () => {
    const calls = [];
    const fakeInvoke = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (cmd === 'desktop_pick_save_path') return '/Users/test/Desktop/Appunti.pdf';
      return null;
    };

    const resSaved = await saveExportFile(new Uint8Array([9, 8]), 'Appunti.pdf', {
      runtimeWin: { __TAURI_INTERNALS__: { invoke: fakeInvoke } },
      fallbackDownloadFn: () => { throw new Error('Should not trigger browser download'); }
    });
    assert.deepEqual(resSaved, {
      saved: true,
      cancelled: false,
      path: '/Users/test/Desktop/Appunti.pdf',
      via: 'tauri'
    });
    assert.equal(calls[0].cmd, 'desktop_pick_save_path');
    assert.deepEqual(calls[0].args, {
      defaultPath: 'Appunti.pdf',
      filterName: 'Documento PDF',
      extensions: ['pdf']
    });
    assert.equal(calls[1].cmd, 'desktop_write_file');
    assert.deepEqual(calls[1].args, new Uint8Array([9, 8]));
    assert.equal(calls[1].opts.headers['x-file-path'], encodeURIComponent('/Users/test/Desktop/Appunti.pdf'));

    const cancelInvoke = async (cmd) => (cmd === 'desktop_pick_save_path' ? null : null);
    const resCancelled = await saveExportFile(new Uint8Array([1]), 'Appunti.pdf', {
      runtimeWin: { __TAURI_INTERNALS__: { invoke: cancelInvoke } }
    });
    assert.deepEqual(resCancelled, {
      saved: false,
      cancelled: true,
      path: null,
      via: 'tauri'
    });
  });

  it('falls back to browser download outside Tauri', async () => {
    const downloaded = [];
    const res = await saveExportFile('hello', 'backup.inknote', {
      runtimeWin: {},
      fallbackDownloadFn: (data, filename, opts) => {
        downloaded.push({ data, filename, opts });
      }
    });
    assert.deepEqual(res, { saved: true, cancelled: false, path: null, via: 'browser' });
    assert.equal(downloaded.length, 1);
    assert.equal(downloaded[0].filename, 'backup.inknote');
  });

  it('resolves public app URL across dev, hosting, custom env, and rejects non-http protocols', () => {
    assert.equal(
      resolvePublicAppBaseUrl({
        envBridgeUrl: 'https://custom.inknote.app/',
        currentOrigin: 'tauri://localhost',
        projectId: 'inknote-studio'
      }),
      'https://custom.inknote.app'
    );
    assert.equal(
      resolvePublicAppBaseUrl({
        currentOrigin: 'http://localhost:3000',
        currentPathname: '/',
        projectId: 'inknote-studio'
      }),
      'http://localhost:3000'
    );
    assert.equal(
      resolvePublicAppBaseUrl({
        currentOrigin: 'tauri://localhost',
        projectId: 'inknote-studio',
        authDomain: 'inknote-studio.firebaseapp.com'
      }),
      'https://inknote-studio.web.app'
    );
    assert.equal(
      resolvePublicAppBaseUrl({
        currentOrigin: 'http://tauri.localhost',
        projectId: 'remixed-project-id',
        authDomain: 'custom-auth.example.com'
      }),
      'https://custom-auth.example.com'
    );
    assert.equal(
      resolvePublicAppBaseUrl({
        envBridgeUrl: 'javascript:alert(1)',
        currentOrigin: 'tauri://localhost'
      }),
      ''
    );
  });

  it('validates loopback port, state nonce, and bridge query parameters strictly', () => {
    const state = generateOAuthState();
    assert.equal(isValidOAuthState(state), true);
    assert.equal(isValidOAuthState('short'), false);
    assert.equal(isValidOAuthState('bad space inside state token'), false);
    assert.equal(isValidLoopbackPort(80), false);
    assert.equal(isValidLoopbackPort(54321), true);
    assert.equal(isDesktopAuthBridgeRequest('?desktop_auth=1&port=54321'), true);
    assert.equal(isDesktopAuthBridgeRequest('?addFriend=alice'), false);

    const url = buildDesktopAuthBridgeUrl({
      baseUrl: 'https://inknote-studio.web.app',
      port: 54321,
      state,
      mode: 'contacts',
      loginHint: 'user@example.com',
      inApp: true
    });
    const parsed = parseDesktopAuthBridgeParams(new URL(url).search);
    assert.deepEqual(parsed, {
      isBridge: true,
      valid: true,
      port: 54321,
      state,
      mode: 'contacts',
      loginHint: 'user@example.com',
      inApp: true
    });

    assert.equal(parseDesktopAuthBridgeParams('?desktop_auth=1&port=80&state=' + state).valid, false);
    assert.equal(parseDesktopAuthBridgeParams('?desktop_auth=1&port=54321&state=bad!').valid, false);
    assert.equal(parseDesktopAuthBridgeParams('?desktop_auth=1&port=54321&state=' + state + '&mode=evil').valid, false);
  });

  it('orchestrates desktop OAuth with in-app popup by default, fallback to external browser, and active cancellation', async () => {
    const invocations = [];
    const invoke = async (cmd, args) => {
      invocations.push({ cmd, args });
      if (cmd === 'desktop_oauth_start') return 49152;
      if (cmd === 'desktop_oauth_open_popup') return null;
      if (cmd === 'desktop_oauth_wait') {
        return { idToken: 'id-tok-123', accessToken: 'acc-tok-456', email: 'u@example.com', mode: 'signin' };
      }
      return null;
    };

    const result = await runDesktopGoogleOAuth({
      bridgeBaseUrl: 'https://inknote-studio.web.app',
      mode: 'signin',
      tauriInvokeFn: invoke
    });

    assert.deepEqual(result, {
      idToken: 'id-tok-123',
      accessToken: 'acc-tok-456',
      email: 'u@example.com',
      mode: 'signin'
    });
    assert.equal(invocations[0].cmd, 'desktop_oauth_start');
    assert.equal(invocations[1].cmd, 'desktop_oauth_open_popup');
    assert.match(invocations[1].args.url, /^https:\/\/inknote-studio\.web\.app\/\?desktop_auth=1&mode=signin&port=49152&state=.*&inapp=1$/);
    assert.equal(invocations[2].cmd, 'desktop_oauth_wait');
    assert.equal(hasActiveDesktopOAuth(), false);

    // Fallback al browser esterno se popup interno fallisce
    const fallbackInvocations = [];
    await runDesktopGoogleOAuth({
      bridgeBaseUrl: 'https://inknote-studio.web.app',
      tauriInvokeFn: async (cmd, args) => {
        fallbackInvocations.push({ cmd, args });
        if (cmd === 'desktop_oauth_start') return 49154;
        if (cmd === 'desktop_oauth_open_popup') throw new Error('popup unsupported');
        if (cmd === 'desktop_oauth_wait') return { idToken: 'id-fb', mode: 'signin' };
        return null;
      }
    });
    assert.equal(fallbackInvocations[1].cmd, 'desktop_oauth_open_popup');
    assert.equal(fallbackInvocations[2].cmd, 'desktop_open_external_url');
    assert.doesNotMatch(fallbackInvocations[2].args.url, /inapp=1/);

    // Cancellazione esplicita mentre OAuth è in attesa
    let resolveWait;
    const cancelCalls = [];
    const pendingPromise = runDesktopGoogleOAuth({
      bridgeBaseUrl: 'https://inknote-studio.web.app',
      tauriInvokeFn: (cmd, args) => {
        if (cmd === 'desktop_oauth_start') return Promise.resolve(49155);
        if (cmd === 'desktop_oauth_open_popup') return Promise.resolve();
        if (cmd === 'desktop_oauth_cancel') {
          cancelCalls.push(args.state);
          resolveWait?.({ cancelled: true });
          return Promise.resolve();
        }
        if (cmd === 'desktop_oauth_wait') {
          return new Promise((resolve) => {
            resolveWait = resolve;
          });
        }
        return Promise.resolve();
      }
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(hasActiveDesktopOAuth(), true);
    assert.equal(await cancelActiveDesktopOAuth(), true);
    await assert.rejects(pendingPromise, (err) => err?.code === 'auth/popup-closed-by-user');
    assert.equal(cancelCalls.length >= 1, true);
    assert.equal(hasActiveDesktopOAuth(), false);
  });
});
