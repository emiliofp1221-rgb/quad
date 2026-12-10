import nspell, { type NSpellInstance } from 'nspell'
import affRaw from '@dict/en.aff?raw'
import dicUrl from '@dict/en.dic?url'

/* ============================================================================
   The Hunspell dictionary — the ONLY module that pulls in nspell and the 551 KB
   word list, and the reason it is a file of its own.

   Nothing may import this statically. `spellcheck.ts` reaches it through a
   dynamic `import()` (the house pattern, copied from `await import('jspdf')` in
   `bragsheets.ts`), which is what keeps the dictionary in its own lazy chunk
   instead of the eagerly-loaded index bundle. `vite.config.ts` has no
   `manualChunks`, so a static import here would be paid by every visitor to the
   marketing page.

   Two different loading strategies, on purpose:

     · index.aff (3 KB) is `?raw` — inlined into this chunk. It is the affix
       ruleset and is needed before anything can be checked.
     · index.dic (551 KB) is `?url` — emitted as a SEPARATE asset and fetched at
       runtime, so half a megabyte of word list is never parsed as JavaScript.
       Being an emitted asset also lands it under /assets/, which vercel.json's
       SPA rewrite excludes; served from anywhere else it would quietly return
       index.html and every word in the essay would look misspelled.

   `connect-src 'self'` already covers the fetch, and nothing here is WASM or a
   blob worker, so the Content-Security-Policy needs no change.
   ============================================================================ */

let pending: Promise<NSpellInstance> | null = null

/** Build (once per tab) and hand back the Hunspell checker. */
export function loadChecker(): Promise<NSpellInstance> {
  pending ??= (async () => {
    const res = await fetch(dicUrl)
    if (!res.ok) throw new Error(`dictionary fetch failed: ${res.status}`)
    return nspell(affRaw, await res.text())
  })().catch((err) => {
    // Don't cache a failure — a flaky first load should be retryable, and the
    // checker degrades to "nothing is misspelled" rather than to a broken editor.
    pending = null
    throw err
  })
  return pending
}
