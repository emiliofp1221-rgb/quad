import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

/* The spell checker's Hunspell dictionary (see src/lib/spellcheck-engine.ts).
   `dictionary-en`'s own entry point cannot be used in a browser build: it is
   `fs.readFile` + top-level await, and its package exports map is the bare
   string "./index.js", so `dictionary-en/index.dic` is not a resolvable
   subpath either. Aliasing the two data files by absolute path sidesteps the
   exports map entirely while keeping the package as the tracked source of the
   data (licence, provenance, updates) rather than vendoring 551 KB into src/.

   The .aff (3 KB) is imported `?raw` and inlined; the .dic (551 KB) is imported
   `?url` so it stays a SEPARATE emitted asset that is fetched on demand — not a
   half-megabyte string literal parsed as JavaScript on every load. Being an
   emitted asset also puts it under /assets/, which vercel.json's SPA rewrite
   excludes; served from anywhere else it would silently return index.html. */
const dict = (file: string) =>
  fileURLToPath(new URL(`./node_modules/dictionary-en/${file}`, import.meta.url))

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  resolve: {
    /* The ARRAY form with prefix regexes, not the object form. A plain string
       alias is matched against the whole specifier, and these are imported with
       a `?raw` / `?url` suffix — Rolldown then fails to resolve
       "@dict/en.aff?raw" and the build dies. An unanchored regex matches the
       prefix and leaves the query attached to the rewritten path. */
    alias: [
      { find: /^@dict\/en\.aff/, replacement: dict('index.aff') },
      { find: /^@dict\/en\.dic/, replacement: dict('index.dic') },
    ],
  },
  server: {
    port: 5199,
  },
  build: {
    chunkSizeWarningLimit: 900,
  },
})
