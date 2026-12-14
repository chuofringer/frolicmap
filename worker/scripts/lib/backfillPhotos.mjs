/**
 * Pure helpers for the photo backfill (issue #299).
 *
 * Split out of `worker/scripts/backfill-photos.mjs` so the parsing/SQL logic
 * is unit-testable without touching the network, D1, or Overpass — same
 * split as `backfillAddresses.mjs`.
 *
 * LICENSE SCOPE (deliberately narrow — see the entry-point file header for
 * the full rationale): a candidate photo is only ever accepted from
 *
 *   1. an OSM `wikimedia_commons=File:*` tag, or
 *   2. an OSM `image=*` tag whose value resolves to a Wikimedia Commons file
 *      (either a `commons.wikimedia.org/wiki/File:*` page or a raw
 *      `upload.wikimedia.org/.../<filename>` URL) —
 *
 * every other `image=*` value (an arbitrary external host, a Flickr page, a
 * Commons `Category:` with no single representative file) is a SKIP, never a
 * best-effort guess. Attribution always comes from the Commons API's
 * `extmetadata`, never invented.
 */

import { esc } from './seedSql.mjs'
import { isAllowedPhotoUrl } from '../../../shared/photoHost.ts'
import { parseOverpassResponse } from '../../../shared/osm.ts'

/**
 * Parse `osm-{type}-{id}` (the id shape `shared/osm.ts::overpassElementToItem`
 * assigns) back into its Overpass element reference. Returns null for any
 * other id shape (non-OSM source rows never match this pattern).
 */
export function parseOsmItemId(id) {
  const m = typeof id === 'string' ? id.match(/^osm-(node|way|relation)-(\d+)$/) : null
  if (!m) return null
  return { type: m[1], id: Number(m[2]) }
}

/**
 * Group parsed OSM element refs by type and build one Overpass QL query that
 * re-fetches their tags by id — the only way to get `image`/`wikimedia_commons`
 * back, since the ingested `items` row never stored the raw OSM tag bag.
 * Returns null for an empty input (nothing to query).
 */
export function buildOverpassTagsQuery(elements, timeoutSec = 180) {
  if (!elements.length) return null
  const byType = { node: [], way: [], relation: [] }
  for (const el of elements) byType[el.type]?.push(el.id)
  const clauses = Object.entries(byType)
    .filter(([, ids]) => ids.length > 0)
    .map(([type, ids]) => `  ${type}(id:${ids.join(',')});`)
  return `[out:json][timeout:${timeoutSec}];\n(\n${clauses.join('\n')}\n);\nout tags;`
}

const COMMONS_FILE_PAGE_RE = /^https?:\/\/commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/i
// e.g. https://upload.wikimedia.org/wikipedia/commons/a/ab/Some_Photo.jpg
const COMMONS_UPLOAD_RE = /^https?:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)$/i

/**
 * Decide whether an element's OSM tags name a Commons file, and which one.
 *
 * Returns `{ title, tagUsed }` (title is a `File:...` Commons page title) on
 * a usable candidate, `{ skip: reason }` when a tag exists but isn't
 * resolvable to one specific file (a `Category:` value, a non-Commons image
 * host), or `null` when neither tag is present at all.
 */
/** Decode a percent-escaped URL segment; null when the escape is invalid. */
function safeDecodeURIComponent(value) {
  try { return decodeURIComponent(value) } catch { return null }
}

export function resolveCommonsTitle(tags) {
  if (!tags || typeof tags !== 'object') return null

  const wc = typeof tags.wikimedia_commons === 'string' ? tags.wikimedia_commons.trim() : ''
  if (wc) {
    if (wc.startsWith('File:')) return { title: wc, tagUsed: 'wikimedia_commons' }
    if (wc.startsWith('Category:')) {
      return { skip: `wikimedia_commons is a Category ("${wc}"), not a File — ambiguous which photo, skipping` }
    }
    return { skip: `wikimedia_commons value "${wc}" is neither File: nor Category: — skipping` }
  }

  const image = typeof tags.image === 'string' ? tags.image.trim() : ''
  if (image) {
    const pageMatch = image.match(COMMONS_FILE_PAGE_RE)
    if (pageMatch) {
      const title = safeDecodeURIComponent(pageMatch[1])
      if (title) return { title, tagUsed: 'image' }
      return { skip: `image tag "${image}" has an invalid percent escape — skipping` }
    }
    const uploadMatch = image.match(COMMONS_UPLOAD_RE)
    if (uploadMatch) {
      const title = safeDecodeURIComponent(uploadMatch[1])
      if (title) return { title: `File:${title}`, tagUsed: 'image' }
      return { skip: `image tag "${image}" has an invalid percent escape — skipping` }
    }
    return { skip: `image tag "${image}" is not a Wikimedia Commons URL — not a license-safe source, skipping` }
  }

  return null
}

/** Commons API URL for one file's imageinfo (url + extmetadata). */
export function commonsImageInfoUrl(title) {
  const params = new URLSearchParams({
    action: 'query',
    titles: title,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    format: 'json',
    formatversion: '2',
  })
  return `https://commons.wikimedia.org/w/api.php?${params.toString()}`
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Resolve one entity match (`&name;`, `&#NNN;`, `&#xHH;`); unknown or invalid ones are left as-is. */
function decodeEntity(match, body) {
  if (body[0] === '#') {
    const hex = body[1] === 'x' || body[1] === 'X'
    const cp = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
    if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return match
    return String.fromCodePoint(cp)
  }
  return Object.hasOwn(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : match
}

/**
 * Convert Commons' `Artist` HTML fragment to plain text (stored as text, rendered as text).
 * Tags are removed until the string stops changing (so `<<b>script>` cannot reassemble a tag),
 * leftover angle brackets are dropped, and entities are decoded in a single pass so
 * `&amp;lt;` becomes `&lt;`, never `<`.
 */
export function stripHtml(html) {
  if (typeof html !== 'string') return ''
  let text = html
  let prev
  do {
    prev = text
    text = text.replace(/<[^>]*>/g, '')
  } while (text !== prev)
  text = text.replace(/[<>]/g, '')
  return text
    .replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g, decodeEntity)
    .replace(/\s+/g, ' ')
    .trim()
}

/** The URL string when it is a well-formed `https://` URL with no whitespace or `|`, else null. */
function httpsUrlOrNull(value) {
  if (typeof value !== 'string' || /[\s|]/.test(value)) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/**
 * The Commons file-description page for an `imageinfo[0]`: the API's
 * `descriptionurl` when it is on commons.wikimedia.org, else derived from the
 * page title (`File:Foo bar.jpg` -> `.../wiki/File:Foo_bar.jpg`).
 */
function commonsFilePageUrl(info, page) {
  const given = httpsUrlOrNull(info.descriptionurl)
  if (given && new URL(given).hostname === 'commons.wikimedia.org') return given
  if (typeof page.title === 'string' && /^File:\S/.test(page.title)) {
    return httpsUrlOrNull(`https://commons.wikimedia.org/wiki/${encodeURI(page.title.replace(/ /g, '_'))}`)
  }
  return null
}

/**
 * Parse a Commons API `query.pages[0]` response into `{ url, attribution }`,
 * or null when the page is missing/a redlink or carries no usable imageinfo.
 *
 * `attribution` is always built from `extmetadata` — never fabricated when a
 * field is absent, the string just omits that part. Deliberately has no
 * "Photo:" label baked in: that's a translatable UI string the frontend
 * supplies (`detail.photoAttribution` in en/zh), while the artist name and
 * license code here are proper nouns / standard codes that don't get
 * translated either way.
 */
export function parseCommonsPage(page) {
  if (!page || page.missing || !Array.isArray(page.imageinfo) || !page.imageinfo[0]) return null
  const info = page.imageinfo[0]
  if (!info.url) return null

  const meta = info.extmetadata || {}
  const artist = meta.Artist?.value ? stripHtml(meta.Artist.value) : ''
  const license = meta.LicenseShortName?.value ? stripHtml(meta.LicenseShortName.value) : ''

  let attribution
  if (artist && license) attribution = `${artist} / Wikimedia Commons (${license})`
  else if (artist) attribution = `${artist} / Wikimedia Commons`
  else if (license) attribution = `Wikimedia Commons (${license})`
  else attribution = 'Wikimedia Commons'

  // CC BY / CC BY-SA ask for a link to the source and the licence (issue #18).
  // No schema change: the text stays first and the URLs ride along as a
  // parseable ` | <file page> | <licence>` suffix (either may be absent) that
  // `src/utils/photoCredit.ts::parsePhotoCredit` reads back. Each URL is
  // only appended when present and well-formed (https; the file page must be
  // on commons.wikimedia.org) — never fabricated.
  const sourceUrl = commonsFilePageUrl(info, page)
  const licenceUrl = httpsUrlOrNull(meta.LicenseUrl?.value ? stripHtml(meta.LicenseUrl.value) : '')
  if (sourceUrl) attribution += ` | ${sourceUrl}`
  if (licenceUrl) attribution += ` | ${licenceUrl}`

  return { url: info.url, attribution }
}

/**
 * One idempotent UPDATE for a single row's photo. Guarded on
 * `photo_url IS NULL` so applying a batch can never clobber a photo set in
 * the meantime (by a later run, or a curator) and a re-apply is a no-op.
 * Only `photo_url`, `photo_attribution`, and `updated_at` are ever written.
 */
export function buildPhotoUpdateStatement(id, photoUrl, attribution, updatedAtIso) {
  return (
    `UPDATE items SET photo_url=${esc(photoUrl)}, photo_attribution=${esc(attribution)}, ` +
    `updated_at=${esc(updatedAtIso)} WHERE id=${esc(id)} AND photo_url IS NULL;`
  )
}

/**
 * Guarded wrapper around `buildPhotoUpdateStatement`: the only path the
 * backfill script uses to emit a write. Returns `{ statement }` when
 * `photoUrl` passes `shared/photoHost.ts::isAllowedPhotoUrl` (https + the
 * Wikimedia allow-list), else `{ skip: reason }` so the caller counts the row
 * as skipped and writes nothing.
 */
export function buildGuardedPhotoUpdate(id, photoUrl, attribution, updatedAtIso) {
  if (typeof photoUrl !== 'string' || !isAllowedPhotoUrl(photoUrl)) {
    return { skip: `photo URL "${photoUrl}" is not an https URL on the Wikimedia allow-list — not written` }
  }
  return { statement: buildPhotoUpdateStatement(id, photoUrl, attribution, updatedAtIso) }
}

/** True for a `Content-Type` header value that names an image (verification gate). */
export function isImageContentType(contentType) {
  return typeof contentType === 'string' && /^image\//i.test(contentType.trim())
}

/**
 * Guard against ever emitting a write for a row this job shouldn't touch:
 * every row must be `source_type='osm'` with a `photo_url` already null.
 * Mirrors `assertInputRows` in `backfillAddresses.mjs`.
 */
export function assertInputRows(rows) {
  if (!Array.isArray(rows)) throw new Error('input must be an array of rows')
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error(`invalid row: ${JSON.stringify(row)}`)
    if (row.id === undefined || row.id === null || row.id === '') {
      throw new Error(`row missing id: ${JSON.stringify(row)}`)
    }
    if (row.source_type !== 'osm') {
      throw new Error(`row ${row.id} has source_type '${row.source_type}' — this job is OSM-tag-only`)
    }
    if (row.photo_url != null && row.photo_url !== '') {
      throw new Error(`row ${row.id} already has a photo_url — refusing to overwrite`)
    }
  }
  return rows
}

/**
 * Parse `items.attributes` looking for the `photo_candidate` the ingest path
 * (`shared/osm.ts::resolvePhotoCandidateFromTags`) may have stashed there.
 * When present, the row already carries a resolved Commons title — this
 * script can skip re-querying Overpass for it entirely and go straight to
 * the Commons lookup/verification step, same as a candidate resolved from a
 * freshly-fetched Overpass tag.
 *
 * `attributesJson` may be the raw TEXT column value (a JSON string), an
 * already-parsed object (the D1 JSON export shape can go either way), or
 * absent. Never throws — a malformed or unrelated `attributes` blob (other
 * importers write other keys there) is just "no candidate", not an error.
 */
export function parseAttributesPhotoCandidate(attributesJson) {
  if (attributesJson == null || attributesJson === '') return null
  let obj
  if (typeof attributesJson === 'string') {
    try { obj = JSON.parse(attributesJson) } catch { return null }
  } else if (typeof attributesJson === 'object') {
    obj = attributesJson
  } else {
    return null
  }
  const cand = obj?.photo_candidate
  if (!cand || cand.kind !== 'commons' || typeof cand.title !== 'string' || !cand.title.startsWith('File:')) {
    return null
  }
  return { title: cand.title, tagUsed: 'attributes' }
}

/** Split an array into fixed-size chunks (last chunk may be shorter). */
export function chunk(arr, size) {
  if (!Number.isInteger(size) || size < 1) throw new Error(`chunk size must be a positive integer, got ${size}`)
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/**
 * Fetch tags for one batch of OSM elements via Overpass. Returns a Map keyed
 * by `type-id`, or null on a transient failure (network error / non-OK status
 * / non-JSON body) so the caller can skip the whole batch WITHOUT caching null
 * tags — a null-tags cache entry would make the batch look permanently missed
 * on re-run.
 *
 * `fetchImpl` is injectable for tests; defaults to the global fetch.
 */
export async function fetchOverpassTagsBatch(elements, { fetchImpl = fetch, userAgent, url } = {}) {
  const query = buildOverpassTagsQuery(elements)
  if (!query) return new Map()
  let res
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'User-Agent': userAgent, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
    })
  } catch (err) {
    console.error(`  Overpass network error: ${err.message}`)
    return null
  }
  if (!res.ok) {
    console.error(`  Overpass returned ${res.status}; skipping this batch`)
    return null
  }
  let body
  try {
    body = await res.json()
  } catch (err) {
    console.error(`  Overpass returned non-JSON body: ${err.message}`)
    return null
  }
  // Overpass answers 200 with a `remark` when a query times out or runs out of
  // memory; the elements are then partial, so an absent one is not a miss.
  const { elements: found, remark } = parseOverpassResponse(body)
  if (remark) {
    console.error(`  Overpass returned a partial result (${remark}); skipping this batch`)
    return null
  }
  const out = new Map()
  for (const el of found) {
    out.set(`${el.type}-${el.id}`, el.tags ?? {})
  }
  return out
}

/**
 * Look up + verify one Commons candidate.
 * Returns { ok: true, url, attribution } on success, or an { ok: false, ... }
 * tagged result:
 *   - transient: true/false — network errors, 429, and 5xx are transient
 *     (never written to the cache, so a re-run retries them); a genuinely
 *     missing file or a verification failure on a definitive response is not
 *     transient and IS cached as a miss
 *   - notAllowed: true — the resolved URL is off the allow-list; the URL is
 *     checked BEFORE it is fetched, so this never reaches the verify fetch
 *
 * `fetchImpl` is injectable for tests; defaults to the global fetch.
 */
export async function resolveAndVerify(candidate, { fetchImpl = fetch, userAgent } = {}) {
  let res
  try {
    res = await fetchImpl(commonsImageInfoUrl(candidate.title), { headers: { 'User-Agent': userAgent } })
  } catch (err) {
    console.error(`  Commons API network error for "${candidate.title}": ${err.message}`)
    return { ok: false, transient: true }
  }
  if (!res.ok) {
    const transient = res.status === 429 || res.status >= 500
    console.error(`  Commons API returned ${res.status} for "${candidate.title}"; skipping`)
    return { ok: false, transient }
  }
  let body
  try {
    body = await res.json()
  } catch (err) {
    console.error(`  Commons API returned non-JSON body for "${candidate.title}": ${err.message}`)
    return { ok: false, transient: true }
  }
  // MediaWiki reports rate limits and server trouble as a 200 with an `error`
  // body. That says nothing about whether the file exists.
  if (body?.error) {
    console.error(`  Commons API error "${body.error.code}" for "${candidate.title}"; skipping`)
    return { ok: false, transient: true }
  }
  const page = body?.query?.pages?.[0]
  const parsed = parseCommonsPage(page)
  if (!parsed) {
    console.error(`  no usable imageinfo for "${candidate.title}"; skipping`)
    return { ok: false, transient: false }
  }

  // The allow-list is checked BEFORE the URL is fetched: an untrusted host
  // must never leak the viewer's request, and no verification fetch should
  // happen for it.
  if (!isAllowedPhotoUrl(parsed.url)) {
    console.error(`  resolved URL "${parsed.url}" is not on the Wikimedia allow-list; skipping`)
    return { ok: false, notAllowed: true }
  }

  // Verify the actual media URL is a live, fetchable image — never trust the
  // API response alone.
  let verifyRes
  try {
    verifyRes = await fetchImpl(parsed.url, { headers: { 'User-Agent': userAgent } })
  } catch (err) {
    console.error(`  verification network error for ${parsed.url}: ${err.message}`)
    return { ok: false, transient: true }
  }
  if (verifyRes.status !== 200 || !isImageContentType(verifyRes.headers.get('content-type'))) {
    // A 429/5xx on the verify fetch is a temporary condition — retry, don't
    // record a permanent miss. A definitive failure (404, wrong content-type
    // on a 200) is genuine and cached.
    const transient = verifyRes.status === 429 || verifyRes.status >= 500
    console.error(`  verification failed for ${parsed.url} (status ${verifyRes.status}, content-type ${verifyRes.headers.get('content-type')}); skipping`)
    return { ok: false, transient }
  }
  return { ok: true, url: parsed.url, attribution: parsed.attribution }
}
