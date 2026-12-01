import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

/**
 * Old social card URLs must keep resolving. Every frolicmap.app link shared
 * before per-metro cards shipped points at the old NYC card or the old root
 * card; with the files gone, the SPA fallback would serve index.html with a
 * 200 and the posts would show a broken card. The 301s in public/_redirects
 * send those URLs to the current home card.
 */
const root = path.resolve(__dirname, '../..')
const REDIRECTS = readFileSync(path.join(root, 'public/_redirects'), 'utf8')

describe('old social card URLs', () => {
  it('redirects the retired card URLs to the home card with a 301', () => {
    expect(REDIRECTS).toContain('/og/frolicmap-nyc-2026-10.png  /og/frolicmap-home.png  301')
    expect(REDIRECTS).toContain('/og-image.png  /og/frolicmap-home.png  301')
  })

  it('does not point a redirect at a file that does not exist', () => {
    const targets = [...REDIRECTS.matchAll(/^\S+\s+(\/\S+)\s+301/gm)].map((m) => m[1])
    expect(targets.length).toBeGreaterThanOrEqual(2)
    for (const target of targets) {
      expect(existsSync(path.join(root, 'public', target)), target).toBe(true)
    }
  })
})
