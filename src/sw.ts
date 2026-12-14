/// <reference lib="webworker" />
/**
 * Service worker — issue #521. `vite-plugin-pwa`'s `injectManifest` strategy
 * bundles this file with Rollup/Workbox and injects the precache manifest at
 * `self.__WB_MANIFEST` (see `vite.config.ts`).
 *
 * Routing decisions live in `src/pwa/cachingStrategy.ts` (unit-tested there,
 * with no Workbox/self dependency) — this file only wires each
 * `CacheDecision` to a Workbox strategy. Keep new caching rules in that
 * module, not here, so they stay testable.
 */
import { clientsClaim } from 'workbox-core'
import { PrecacheFallbackPlugin, precacheAndRoute } from 'workbox-precaching'
import { registerRoute } from 'workbox-routing'
import { CacheFirst, NetworkFirst, NetworkOnly } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'
import { decideCachingStrategy } from './pwa/cachingStrategy'

declare const self: ServiceWorkerGlobalScope

// Constraint 4 (issue #521): with CI direct-upload deploys, an old client
// must not keep running an old shell against a new API for longer than
// necessary. `skipWaiting` + `clientsClaim` narrow that window; they don't
// close it (a request already in flight when the new worker activates still
// finishes on the old one) — the dynamic-import reload handler registered in
// `src/pwa/registerServiceWorker.ts` covers what's left.
self.skipWaiting()
clientsClaim()

// Network-first navigations are registered BEFORE the precache: Workbox
// matches routes in registration order, and precacheAndRoute maps `/` to the
// cached index.html — it must not shadow the network-first rule (otherwise a
// returning visitor always gets the previous shell first).
// The manifest vite-plugin-pwa injects here already excludes the MapLibre
// chunk (see `injectManifest.globIgnores` in `vite.config.ts`); MapLibre gets
// its own cache-first route below.
const NAV_CACHE = 'frolicmap-app-shell'
const MAPLIBRE_CACHE = 'frolicmap-maplibre-chunk'
const BASEMAP_CACHE = 'frolicmap-basemap-cdn'

// Rule 2 — network-first navigations, EXCLUDING /cities*
// (`decideCachingStrategy` returns 'network-only' for those; returning false
// here means "don't intercept," so the browser's normal request continues to
// Pages' static-file-wins resolution untouched).
registerRoute(
  ({ url, request }) => {
    if (request.mode !== 'navigate') return false
    return decideCachingStrategy({ url, isNavigation: true, sameOrigin: url.origin === self.location.origin }) === 'navigate-shell'
  },
  new NetworkFirst({
    cacheName: NAV_CACHE,
    networkTimeoutSeconds: 3,
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      // Bounded staleness: the app shell is small and re-synced every visit,
      // so a few days is plenty — and it must not accumulate forever.
      new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 7 * 24 * 60 * 60 }),
      // First visit (or an expired cache entry) has no navigation-cache hit.
      // Fall back to the precached app shell so `/` still opens offline.
      // Matched BEFORE precacheAndRoute runs; the precache only serves the
      // static assets, so without this the route would answer `/` with a
      // network error instead of the shell.
      new PrecacheFallbackPlugin({ fallbackURL: '/index.html' }),
    ],
  }),
)

// Rule 1 — explicit, defense-in-depth NetworkOnly for /api/*. Unmatched
// requests already bypass the SW entirely, so this isn't load-bearing for
// correctness today, but it makes the "never cache /api" rule an assertion
// Workbox enforces rather than an absence someone could accidentally close
// over with a broader route later.
registerRoute(
  ({ url }) => decideCachingStrategy({ url, isNavigation: false, sameOrigin: url.origin === self.location.origin }) === 'network-only',
  new NetworkOnly(),
)

// Rule 4 — the MapLibre GL chunk. Content-hashed filename means cache-first
// is always safe: a new build ships a new URL, never a stale hit.
registerRoute(
  ({ url }) =>
    decideCachingStrategy({ url, isNavigation: false, sameOrigin: url.origin === self.location.origin }) ===
    'cache-first-maplibre',
  new CacheFirst({
    cacheName: MAPLIBRE_CACHE,
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 4, maxAgeSeconds: 30 * 24 * 60 * 60 }),
    ],
  }),
)

// Rule 5 — third-party basemap style/tile/glyph/sprite hosts. Public,
// unauthenticated, slow-changing; opportunistic cache-first with a bounded
// entry count (tiles are numerous) and a cap that trades staleness for
// "still renders something on a flaky connection."
registerRoute(
  ({ url }) =>
    decideCachingStrategy({ url, isNavigation: false, sameOrigin: url.origin === self.location.origin }) ===
    'cache-first-basemap-cdn',
  new CacheFirst({
    cacheName: BASEMAP_CACHE,
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 500, maxAgeSeconds: 7 * 24 * 60 * 60 }),
    ],
  }),
)

// Precache last: every explicit route above wins, so `/` navigations hit the
// network-first rule even though `precacheAndRoute` maps `/` to the cached
// index.html (the ticket's fix). The precache itself is for the assets
// (hashed js/css/html) — offline navigations fall back to the precached
// index.html via PrecacheFallbackPlugin in the navigation route above.
precacheAndRoute(self.__WB_MANIFEST)
