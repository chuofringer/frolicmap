import { describe, it, expect, vi } from 'vitest'
import {
  resolveAndVerify, fetchOverpassTagsBatch,
  // @ts-expect-error — plain-JS script lib, no type declarations by design.
} from '../scripts/lib/backfillPhotos.mjs'
import {
  reverseGeocode,
  // @ts-expect-error — plain-JS script lib, no type declarations by design.
} from '../scripts/lib/backfillAddresses.mjs'

// ---------- fakes ----------

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => {
      if (body instanceof Error) throw body
      return body
    },
  }
}

// A fake Commons page that resolves to an allowed URL.
const COMMONS_PAGE = {
  title: 'File:Photo.jpg',
  imageinfo: [{
    url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg',
    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg',
    extmetadata: {
      Artist: { value: '<a href="https://example.com/user">Jane Doe</a>' },
      LicenseShortName: { value: 'CC BY-SA 4.0' },
    },
  }],
}

function fetchMock(mapping) {
  return vi.fn(async (url) => {
    const key = String(url)
    for (const [prefix, res] of Object.entries(mapping)) {
      if (key.startsWith(prefix)) return res
    }
    return jsonResponse(200, {})
  })
}

// Compare the hostname, not a substring: CodeQL flags the latter.
const isCommonsApi = (url: unknown) => new URL(String(url)).hostname === 'commons.wikimedia.org'

const candidate = { title: 'File:Photo.jpg', tagUsed: 'wikimedia_commons' }

// ---------- resolveAndVerify ----------

describe('resolveAndVerify', () => {
  it('returns ok+url+attribution for a verified Commons image', async () => {
    const f = fetchMock({
      'https://commons.wikimedia.org/': jsonResponse(200, { query: { pages: [COMMONS_PAGE] } }),
      'https://upload.wikimedia.org/': jsonResponse(200, null, { 'content-type': 'image/jpeg' }),
    })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r.ok).toBe(true)
    expect(r.url).toContain('Photo.jpg')
    expect(r.attribution).toContain('Jane Doe')
  })

  it('network error on the API call is transient (not cached)', async () => {
    const f = vi.fn(async () => { throw new Error('socket hang up') })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('429/5xx from the API call are transient', async () => {
    for (const status of [429, 500, 503]) {
      const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(status, {}) })
      const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
      expect(r).toEqual({ ok: false, transient: true })
    }
  })

  it('other API errors are genuine misses (cached)', async () => {
    const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(404, {}) })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: false })
  })

  it('non-JSON API body is transient', async () => {
    const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(200, new Error('bad json')) })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('a 200 with an API error body is transient', async () => {
    const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(200, { error: { code: 'ratelimited' } }) })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('a Commons page with no usable imageinfo is a genuine miss', async () => {
    const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(200, { query: { pages: [{ title: 'File:Bad.jpg' }] } }) })
    const r = await resolveAndVerify({ title: 'File:Bad.jpg' }, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: false })
  })

  it('refuses to fetch a resolved URL off the allow-list (and never calls the verify fetch)', async () => {
    const offHostPage = { ...COMMONS_PAGE, imageinfo: [{ url: 'https://evil.example.com/photo.jpg', thumburl: 'https://evil.example.com/photo.jpg' }] }
    const f = fetchMock({ 'https://commons.wikimedia.org/': jsonResponse(200, { query: { pages: [offHostPage] } }) })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r.ok).toBe(false)
    expect(r.notAllowed).toBe(true)
    // Only the API call happened — no verify fetch was made.
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('verification network error is transient', async () => {
    const f = vi.fn(async (url) => {
      if (isCommonsApi(url)) return jsonResponse(200, { query: { pages: [COMMONS_PAGE] } })
      throw new Error('timeout')
    })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('verification 429/5xx is transient', async () => {
    for (const status of [429, 500, 503]) {
      const f = vi.fn(async (url) => {
        if (isCommonsApi(url)) return jsonResponse(200, { query: { pages: [COMMONS_PAGE] } })
        return jsonResponse(status, null, { 'content-type': 'image/jpeg' })
      })
      const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
      expect(r).toEqual({ ok: false, transient: true })
    }
  })

  it('verification 404 is a genuine miss (cached, not retried)', async () => {
    const f = vi.fn(async (url) => {
      if (isCommonsApi(url)) return jsonResponse(200, { query: { pages: [COMMONS_PAGE] } })
      return jsonResponse(404, null, { 'content-type': 'image/jpeg' })
    })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: false })
  })

  it('verification 200 with a non-image content-type is a genuine miss', async () => {
    const f = vi.fn(async (url) => {
      if (isCommonsApi(url)) return jsonResponse(200, { query: { pages: [COMMONS_PAGE] } })
      return jsonResponse(200, null, { 'content-type': 'text/html' })
    })
    const r = await resolveAndVerify(candidate, { fetchImpl: f, userAgent: 'test' })
    expect(r).toEqual({ ok: false, transient: false })
  })
})

// ---------- fetchOverpassTagsBatch ----------

describe('fetchOverpassTagsBatch', () => {
  it('returns null on network error (batch not cached)', async () => {
    const f = vi.fn(async () => { throw new Error('fail') })
    const r = await fetchOverpassTagsBatch([{ type: 'node', id: 1 }], { fetchImpl: f, url: 'https://overpass.example', userAgent: 'test' })
    expect(r).toBeNull()
  })

  it('returns null on non-OK status', async () => {
    const f = vi.fn(async () => jsonResponse(429, {}))
    const r = await fetchOverpassTagsBatch([{ type: 'node', id: 1 }], { fetchImpl: f, url: 'https://overpass.example', userAgent: 'test' })
    expect(r).toBeNull()
  })

  it('returns null on a non-JSON body', async () => {
    const f = vi.fn(async () => jsonResponse(200, new Error('html page')))
    const r = await fetchOverpassTagsBatch([{ type: 'node', id: 1 }], { fetchImpl: f, url: 'https://overpass.example', userAgent: 'test' })
    expect(r).toBeNull()
  })

  it('returns null on a partial result (200 with a remark)', async () => {
    const f = vi.fn(async () => jsonResponse(200, { elements: [{ type: 'node', id: 1, tags: { name: 'X' } }], remark: 'runtime error: Query timed out' }))
    const r = await fetchOverpassTagsBatch([{ type: 'node', id: 1 }, { type: 'node', id: 2 }], { fetchImpl: f, url: 'https://overpass.example', userAgent: 'test' })
    expect(r).toBeNull()
  })

  it('returns a Map keyed by type-id on success', async () => {
    const f = vi.fn(async () => jsonResponse(200, { elements: [{ type: 'node', id: 1, tags: { name: 'X' } }] }))
    const r = await fetchOverpassTagsBatch([{ type: 'node', id: 1 }], { fetchImpl: f, url: 'https://overpass.example', userAgent: 'test' })
    expect(r.get('node-1')).toEqual({ name: 'X' })
  })
})

// ---------- reverseGeocode ----------

describe('reverseGeocode', () => {
  it('returns ok+address for a 200 response with a road', async () => {
    const f = vi.fn(async () => jsonResponse(200, { address: { road: 'Main St', city: 'SF', house_number: '1' } }))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: true, address: '1 Main St, SF' })
  })

  it('returns ok+null for a 200 response with no road (genuine miss — cached)', async () => {
    const f = vi.fn(async () => jsonResponse(200, { address: { village: 'SF' } }))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: true, address: null })
  })

  it('treats a definitive 4xx as a genuine miss (cached)', async () => {
    const f = vi.fn(async () => jsonResponse(400, {}))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: true, address: null })
  })

  it('is transient on a 403 (client blocked), without retrying', async () => {
    const f = vi.fn(async () => jsonResponse(403, {}))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: false, transient: true })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('is transient after two network errors', async () => {
    const f = vi.fn(async () => { throw new Error('boom') })
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('is transient after two 429s', async () => {
    const f = vi.fn(async () => jsonResponse(429, {}))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('is transient after two 5xx responses', async () => {
    const f = vi.fn(async () => jsonResponse(503, {}))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: false, transient: true })
  })

  it('retries a 429 once and succeeds', async () => {
    let calls = 0
    const f = vi.fn(async () => {
      calls++
      return calls === 1 ? jsonResponse(429, {}) : jsonResponse(200, { address: { road: 'Main St', city: 'SF' } })
    })
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: true, address: 'Main St, SF' })
  })

  it('is transient on a non-JSON 200 body', async () => {
    const f = vi.fn(async () => jsonResponse(200, new Error('nope')))
    const r = await reverseGeocode(37.7, -122.4, { fetchImpl: f, userAgent: 'test', baseUrl: 'https://nominatim.example', sleep: async () => {} })
    expect(r).toEqual({ ok: false, transient: true })
  })
})
