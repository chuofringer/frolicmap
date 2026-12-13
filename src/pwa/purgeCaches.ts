/**
 * Cache-purge logic for the PWA kill switch — issue #47.
 *
 * Pure so it can be unit-tested with a fake `caches` object, without a
 * service worker or a real browser. `registerServiceWorker.ts` wires the
 * navigator/caches globals to this; this file never touches the DOM.
 */

/**
 * A cache is purged when it belongs to us: the runtime caches (`frolicmap-*`)
 * and Workbox's own precache (`workbox-precache-*`) — the latter survives
 * `unregister()`, so deleting only `frolicmap-*` would leave the shipped app
 * shell behind and the kill switch would not actually stop it.
 */
export function isPurgableCacheKey(key: string): boolean {
  return key.startsWith('frolicmap-') || key.startsWith('workbox-precache')
}

/** Delete every frolicmap/workbox cache from `caches`. Returns the deleted keys. */
export async function purgeFrolicmapCaches(
  caches: { keys(): Promise<string[]>; delete(k: string): Promise<boolean> },
): Promise<string[]> {
  const keys = await caches.keys()
  const doomed = keys.filter(isPurgableCacheKey)
  await Promise.all(doomed.map((k) => caches.delete(k)))
  return doomed
}
