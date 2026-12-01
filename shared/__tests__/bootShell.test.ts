import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Boot-shell contract (#30): the crawler fallback in the prerendered city pages
 * must be hidden for JS-enabled visitors without touching the page for crawlers.
 *
 * Three pieces have to agree: public/boot.js adds the `js` class, index.html
 * loads it as a blocking script in <head>, and index.css hides the fallback.
 * This test is the only place that can see all three together — a rename on one
 * side would otherwise silently re-flash static markup.
 */
const root = path.resolve(__dirname, '../..')
const BOOT_JS = readFileSync(path.join(root, 'public/boot.js'), 'utf8')
const INDEX_HTML = readFileSync(path.join(root, 'index.html'), 'utf8')
const INDEX_CSS = readFileSync(path.join(root, 'src/index.css'), 'utf8')
const BOOT_HEADERS = readFileSync(path.join(root, 'public/_headers'), 'utf8')
const MAP_STYLE = readFileSync(path.join(root, 'src/config/mapStyle.ts'), 'utf8')

describe('boot shell (#30)', () => {
  it('boot.js adds the js class to <html>', () => {
    expect(BOOT_JS).toMatch(/classList\.add\('js'\)/)
  })

  it('index.html loads boot.js as a blocking script in <head>, before the body content', () => {
    const head = INDEX_HTML.split('</head>')[0]
    expect(head).toContain('<script src="/boot.js"></script>')
    // Not deferred, not async: it must run before first paint.
    expect(head).not.toMatch(/<script[^>]*(defer|async)[^>]*src="\/boot\.js"/)
  })

  it('boot.js applies the dark class for dark-theme basemaps before first paint', () => {
    expect(BOOT_JS).toMatch(/classList\.add\('dark'\)/)
    expect(BOOT_JS).toMatch(/localStorage\.getItem\('frolicmap\.basemap'\)/)
    expect(BOOT_JS).toMatch(/try\s*\{/)
  })

  it('boot.js dark list matches the `theme: \'dark\'` entries in mapStyle.ts', () => {
    const darkIds = [...MAP_STYLE.matchAll(/id:\s*'([^']+)'[^}]*?theme:\s*'dark'/g)].map((m) => m[1])
    expect(darkIds.length).toBeGreaterThan(0)
    // boot.js is a static file with no imports; extract the ids it checks.
    const bootDarkIds = [...BOOT_JS.matchAll(/basemap === '([^']+)'/g)].map((m) => m[1])
    expect(bootDarkIds.sort()).toEqual(darkIds.sort())
  })

  it('index.html carries no inline <style> for the background — boot.js owns first-paint theming', () => {
    expect(INDEX_HTML).not.toContain('<style>')
  })

  it('public/_headers sets a short Cache-Control on /boot.js', () => {
    expect(BOOT_HEADERS).toMatch(/\/boot\.js\s*\n\s*Cache-Control:\s*public,\s*max-age=3600/)
  })

  it('index.css hides .crawler-fallback once the js class is present', () => {
    expect(INDEX_CSS).toMatch(/html\.js\s+\.crawler-fallback\s*\{[^}]*display:\s*none/)
  })

  it('index.css does NOT hide every child of #root — only the fallback', () => {
    // The static /cities index and the root page carry no .crawler-fallback;
    // a broad rule would break all of them.
    expect(INDEX_CSS).not.toMatch(/html\.js\s+#root/)
  })
})
