import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'worker/.wrangler', 'worker/node_modules', 'coverage']),
  {
    // App code: React + browser globals. Scoped to src/ (+ shared/ types) so
    // the Worker (runtime code, not SPA) is never linted with browser globals
    // and React rules.
    files: ['src/**/*.{ts,tsx}', 'shared/**/*.{ts,tsx}', 'vite.config.ts', 'vitest.config.ts'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    // Worker + its scripts: Node runtime, no React, no browser.
    files: ['worker/**/*.ts'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
  {
    // CLI scripts (.mjs, Node): plain Node globals, no TS.
    files: ['**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
])
