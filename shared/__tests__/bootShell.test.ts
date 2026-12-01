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

  it('index.html carries a static background so the blank map reload does not flash white', () => {
    expect(INDEX_HTML).toContain('<style>html,body{background:#fafafa}')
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
