import { describe, it, expect } from 'vitest'
import { isPurgableCacheKey, purgeFrolicmapCaches } from '../purgeCaches'

function fakeCaches(keys: string[]) {
  const deleted: string[] = []
  return {
    keys: async () => keys,
    delete: async (k: string) => {
      deleted.push(k)
      return true
    },
    deleted,
  }
}

describe('purgeCaches', () => {
  it('keeps only frolicmap-* and workbox-precache-* keys', () => {
    expect(isPurgableCacheKey('frolicmap-app-shell')).toBe(true)
    expect(isPurgableCacheKey('workbox-precache-v2')).toBe(true)
    expect(isPurgableCacheKey('some-other-app')).toBe(false)
    expect(isPurgableCacheKey('workbox-libraries')).toBe(false)
  })

  it('deletes every frolicmap/workbox cache and leaves other caches alone', async () => {
    const caches = fakeCaches([
      'frolicmap-app-shell',
      'frolicmap-maplibre-chunk',
      'frolicmap-basemap-cdn',
      'workbox-precache-v2',
      'unrelated-cache',
    ])
    const deleted = await purgeFrolicmapCaches(caches)
    expect(deleted).toHaveLength(4)
    expect(caches.deleted.sort()).toEqual([
      'frolicmap-app-shell',
      'frolicmap-basemap-cdn',
      'frolicmap-maplibre-chunk',
      'workbox-precache-v2',
    ])
  })
})
