import { cpSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { singleFileOffline } from 'vite-plugin-singlefile-offline'
import { VitePWA } from 'vite-plugin-pwa'

// Git ignores local recordings, but Vite would still copy them from public/.
function publicAssetsPlugin() {
  let publicDir
  return {
    name: 'inknote-public-assets',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir
    },
    writeBundle({ dir }) {
      if (!publicDir || !dir) return
      const excluded = resolve(publicDir, 'assets/aistudio')
      cpSync(publicDir, dir, {
        recursive: true,
        filter: source => resolve(source) !== excluded,
      })
    },
  }
}

function singleFilePwaStubPlugin() {
  const virtualId = 'virtual:pwa-register'
  const resolvedVirtualId = '\0' + virtualId
  return {
    name: 'inknote-singlefile-pwa-stub',
    resolveId(id) {
      if (id === virtualId) return resolvedVirtualId
    },
    load(id) {
      if (id === resolvedVirtualId) {
        return 'export function registerSW() { return () => Promise.resolve(); }'
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const isSingleFile = mode === 'singlefile' || mode === 'singlefileoffline'
  const isTauriBuild = Boolean(process.env.TAURI_ENV_PLATFORM || process.env.TAURI_BUILD === '1')
  let plugins = [tailwindcss(), publicAssetsPlugin()]

  if (mode === 'singlefile') {
    plugins = plugins.concat(singleFilePwaStubPlugin(), viteSingleFile())
  } else if (mode === 'singlefileoffline') {
    // InkNote uses history state without SPA routes. Rewriting the local
    // file path to "/" would cause a SecurityError before the editor starts.
    plugins = plugins.concat(singleFilePwaStubPlugin(), singleFileOffline({ hashRouterPolyfill: false }))
  } else if (isTauriBuild) {
    plugins = plugins.concat(singleFilePwaStubPlugin())
  } else {
    plugins = plugins.concat(
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'apple-touch-icon.png'],
        manifest: {
          id: '/',
          name: 'InkNote Studio',
          short_name: 'InkNote',
          description: 'Prendi appunti a mano su iPad e desktop con penna vettoriale, riconoscimento forme e sincronizzazione cloud.',
          theme_color: '#4f46e5',
          background_color: '#f8fafc',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          lang: 'it',
          icons: [
            { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/__\//, /[?&]desktop_auth=1(?:&|$)/],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      })
    )
  }

  return {
    base: isSingleFile ? './' : '/',
    define: {
      'import.meta.env.VITE_RELEASE_REPOSITORY': JSON.stringify(process.env.VITE_RELEASE_REPOSITORY || process.env.GITHUB_REPOSITORY || 'GiulianDev02/inkNote_studio'),
    },
    plugins,
    build: { copyPublicDir: false },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
    },
  }
})
