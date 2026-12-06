import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages serves the app from a sub-folder (BASE_PATH=/structura/); everywhere else, the root.
const base = process.env.BASE_PATH ?? '/'
const under = (folder: string) => new RegExp(`^${base.replace(/\/$/, '')}/${folder}/`)

export default defineConfig({
  base,
  resolve: {
    alias: [
      // The data model view never parses DBML in the browser (see src/diagram/no-dbml-parser.ts).
      { find: /^@dbml\/core$/, replacement: fileURLToPath(new URL('./src/diagram/no-dbml-parser.ts', import.meta.url)) },
      // One copy of ELK: dbml-erd-viewer asks for 0.11, the app's diagrams use 0.12, with the same API.
      { find: /^elkjs\/lib\/elk\.bundled\.js$/, replacement: createRequire(import.meta.url).resolve('elkjs/lib/elk.bundled.js') },
    ],
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // Icons are generated from public/favicon.svg by pwa-assets.config.ts.
      pwaAssets: { config: true, overrideManifestIcons: true },
      manifest: {
        id: base,
        name: 'Structura: system design, visualised',
        short_name: 'Structura',
        description:
          'Learn system design by seeing it work: interactive architecture diagrams, step-by-step walkthroughs, load tests, narrated videos, quizzes and progress tracking. Works offline.',
        categories: ['education', 'developer', 'productivity'],
        theme_color: '#f7f5ef',
        background_color: '#f7f5ef',
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        shortcuts: [
          { name: 'Quiz', short_name: 'Quiz', url: `${base}?page=quiz`, description: 'Test yourself on the fundamentals' },
          { name: 'Glossary', short_name: 'Glossary', url: `${base}?page=glossary`, description: 'System design terms' },
          { name: 'URL Shortener', short_name: 'URL Shortener', url: `${base}?topic=url-shortener` },
        ],
        // Shown on Android's install sheet and in app stores (captured from the running app at 390x844 and 1536x960).
        screenshots: [
          { src: `${base}screenshots/phone-home.png`, sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: 'Home: continue learning and videos' },
          { src: `${base}screenshots/phone-topic.png`, sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: 'An interactive topic' },
          { src: `${base}screenshots/wide-topic.png`, sizes: '1536x960', type: 'image/png', form_factor: 'wide', label: 'Topic dashboard with diagram and video' },
        ],
      },
      workbox: {
        // Headroom for large chunks (the ELK layout engine is ~1.4 MB),
        // so everything is precached and diagrams work offline.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // wasm: the load simulator, so load tests work offline too.
        globPatterns: ['**/*.{js,css,html,svg,png,jpg,ico,woff2,wasm,txt}'],
        // Store screenshots are for the install sheet, not the app; videos are saved on request.
        // Store screenshots, link-preview cards, videos and the natural voice's 21 MB speech runtime download on demand.
        globIgnores: ['screenshots/**', 'og/**', 'videos/*.mp4', '**/ort-wasm*.wasm', '**/kokoro.worker-*.js'],
        // Push notifications: shows them and opens the page when tapped (public/notify-sw.js).
        importScripts: ['notify-sw.js'],
        runtimeCaching: [
          {
            // Commute-mode lessons saved for offline (learn/commute.ts) play from the cache, seeking
            // included, with no connection; unsaved ones stream as usual.
            urlPattern: ({ url }) => url.pathname.includes('/lessons/') && url.pathname.endsWith('.m4a'),
            handler: 'CacheFirst',
            options: { cacheName: 'structura-lessons', rangeRequests: true, cacheableResponse: { statuses: [200] } },
          },
          {
            // The natural voice's engine: fetched the first time it's switched on, then kept for offline use.
            // (The voice model itself is cached by Transformers.js in its own cache.)
            urlPattern: ({ url }) => /\/assets\/(ort-wasm.*\.wasm|kokoro\.worker-.*\.js)$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'structura-voice-engine', cacheableResponse: { statuses: [200] } },
          },
          {
            // Notion notes (scripts/notion.ts): fresh when online, the last copy when offline.
            urlPattern: ({ url }) => url.pathname.includes('/notion/'),
            handler: 'NetworkFirst',
            options: { cacheName: 'structura-notes', networkTimeoutSeconds: 4, cacheableResponse: { statuses: [200] } },
          },
          {
            // Videos the learner saved for offline (see OfflineVideo.tsx) play from the
            // cache, seeking included; others stream from the network as usual.
            urlPattern: ({ url }) => url.pathname.includes('/videos/') && url.pathname.endsWith('.mp4'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'structura-videos',
              rangeRequests: true,
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
        // Files under /licenses and /videos are real files, not app routes.
        navigateFallbackDenylist: [under('licenses'), under('videos'), under('notion'), under('api'), under('voice-samples')],
      },
    }),
  ],
  // Workers are ES modules: the voice engine (Kokoro) uses import.meta.
  worker: {
    format: 'es',
  },
  // host: true also listens on the local network, so phones and laptops on the same
  // Wi-Fi can open http://<this-PC's-IP>:5173.
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
  },
})
