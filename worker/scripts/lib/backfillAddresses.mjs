/**
 * Pure helpers for the reverse-geocode address backfill (issue #399).
 *
 * These are the response→address formatter and the SQL-emission logic, split
 * out of `worker/scripts/backfill-addresses.mjs` so they can be unit-tested
 * without touching the network, the filesystem or wrangler. The entry point
 * owns all the I/O (Nominatim fetch, rate-limiting, cache file, batch files);
 * everything here is a pure function of its arguments.
 */

import { esc } from './seedSql.mjs'

/**
 * Cache key for a coordinate: `"lat,lng"` rounded to 5 decimal places (~1.1m).
 *
 * Rounding is what makes the JSON-lines cache a stable, dedup'd key — two rows
 * at effectively the same spot share one Nominatim lookup, and a resumed run
 * finds the prior answer. 5dp matches the precision we store coords at.
 */
export function cacheKey(lat, lng) {
  const n = (v) => Number(v).toFixed(5)
  return `${n(lat)},${n(lng)}`
}

/**
 * Build a US street address from a Nominatim `reverse` (jsonv2,
 * addressdetails=1) response, or return `null` to signal "skip this row".
 *
 * Format: `"<house_number> <road>, <city>"`. The house number and city are
 * optional; the **road is mandatory** — with no `road`/`street` in the
 * response there is no street address to compose, and fabricating one (e.g.
 * from the display_name or a bare locality) would be worse than leaving the
 * field null. This mirrors the repo's "don't invent data" rule: SKIP > fake.
 *
 * City falls back through OSM's place hierarchy: city → town → village →
 * suburb (the last covers dense urban parks that only carry a neighbourhood).
 */
export function formatAddress(resp) {
  const a = resp && resp.address
  if (!a || typeof a !== 'object') return null

  const road = typeof a.road === 'string' ? a.road.trim() : ''
  if (!road) return null

  const houseNumber = typeof a.house_number === 'string' ? a.house_number.trim() : ''
  const street = houseNumber ? `${houseNumber} ${road}` : road

  const cityRaw = a.city ?? a.town ?? a.village ?? a.suburb
  const city = typeof cityRaw === 'string' ? cityRaw.trim() : ''

  return city ? `${street}, ${city}` : street
}

/**
 * A single idempotent UPDATE for one row.
 *
 * The `AND (address IS NULL OR address='')` guard is load-bearing: applying a
 * batch can never clobber a curated address (someone may have filled it in
 * between the SELECT and the apply), and re-applying a batch is a no-op. Only
 * `address` and `updated_at` are ever written — no other column is touched.
 */
export function buildUpdateStatement(id, address, updatedAtIso) {
  return (
    `UPDATE items SET address=${esc(address)}, updated_at=${esc(updatedAtIso)} ` +
    `WHERE id=${esc(id)} AND (address IS NULL OR address='');`
  )
}

/**
 * Split an array into fixed-size chunks (last chunk may be shorter).
 */
export function chunk(arr, size) {
  if (!Number.isInteger(size) || size < 1) throw new Error(`chunk size must be a positive integer, got ${size}`)
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/**
 * Validate the backfill input. An `--input` file is operator-supplied and could
 * include anything, so we assert on it and refuse to run rather than trust the
 * export was scoped correctly: every row must carry an id and numeric coords.
 */
export function assertInputRows(rows) {
  if (!Array.isArray(rows)) throw new Error('input must be an array of rows')
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error(`invalid row: ${JSON.stringify(row)}`)
    if (row.id === undefined || row.id === null || row.id === '') {
      throw new Error(`row missing id: ${JSON.stringify(row)}`)
    }
    if (!Number.isFinite(Number(row.lat)) || !Number.isFinite(Number(row.lng))) {
      throw new Error(`row ${row.id} has non-numeric lat/lng`)
    }
  }
  return rows
}

/**
 * Reverse-geocode one coordinate against Nominatim's reverse endpoint.
 *
 * Returns `{ ok: true, address }` on a real response — even when the result
 * has no street (that is a genuine miss and IS cached) — or `{ ok: false,
 * transient: true/false }` on a temporary failure (network error / 429 / 5xx
 * after the single retry / 403 / non-JSON body) which must NOT be cached, so a
 * re-run retries the row. Any OTHER HTTP status (4xx, e.g. an unusable
 * coordinate) is a real response treated as a genuine miss.
 *
 * `fetchImpl`, `userAgent` and `sleep` are injectable for tests; defaults
 * keep production behavior.
 */
export async function reverseGeocode(lat, lng, { fetchImpl = fetch, userAgent, baseUrl, sleep = defaultSleep, retryBackoffMs = 10_000 } = {}) {
  const url =
    `${baseUrl}?format=jsonv2&lat=${encodeURIComponent(lat)}` +
    `&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`
  for (let attempt = 0; attempt < 2; attempt++) {
    let res
    try {
      res = await fetchImpl(url, { headers: { 'User-Agent': userAgent, 'Accept': 'application/json' } })
    } catch (err) {
      if (attempt === 0) { await sleep(retryBackoffMs); continue }
      console.error(`  network error for ${lat},${lng}: ${err.message}`)
      return { ok: false, transient: true }
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt === 0) { await sleep(retryBackoffMs); continue }
      console.error(`  ${res.status} for ${lat},${lng} after retry; skipping`)
      return { ok: false, transient: true }
    }
    // Nominatim blocks a client with 403. Caching that would record every
    // remaining place as having no address.
    if (res.status === 403) {
      console.error(`  403 for ${lat},${lng}; Nominatim may be blocking this client`)
      return { ok: false, transient: true }
    }
    if (!res.ok) {
      console.error(`  ${res.status} for ${lat},${lng}; skipping`)
      return { ok: true, address: null }
    }
    try {
      const parsed = await res.json()
      return { ok: true, address: parsed ? formatAddress(parsed) : null }
    } catch {
      console.error(`  non-JSON response for ${lat},${lng}; skipping (treated as transient)`)
      return { ok: false, transient: true }
    }
  }
  return { ok: false, transient: true }
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}
