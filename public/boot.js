// Adds the `js` class to <html> before the first paint.
//
// Inline scripts are blocked by the Content-Security-Policy (script-src 'self'),
// so this has to be a file. The crawler fallback in the prerendered /cities pages
// is hidden by `html.js .crawler-fallback { display: none }`; boot.js runs before
// the browser paints, so JS-enabled visitors never see it. Crawlers that don't run
// JS keep it — that's all it's for. Must stay a static, dependency-free, near-empty
// file: it blocks rendering and runs on every page load.
document.documentElement.classList.add('js')

// Apply the dark class before first paint too, so dark/satellite basemap users
// don't get a light flash on reload. Keep in sync with the `theme: 'dark'`
// entries in src/config/mapStyle.ts — a test in shared/__tests__/bootShell.test.ts
// enforces that. Unknown ids fall through to light (main.tsx resolves the same way).
{
  try {
    const basemap = localStorage.getItem('frolicmap.basemap')
    if (basemap === 'dark' || basemap === 'satellite') {
      document.documentElement.classList.add('dark')
    }
  } catch { /* localStorage unavailable (private mode) — default light theme */ }
}
