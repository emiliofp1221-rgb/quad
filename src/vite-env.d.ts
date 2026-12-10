/// <reference types="vite/client" />

declare module '@fontsource-variable/newsreader/opsz.css'
declare module '@fontsource-variable/newsreader/opsz-italic.css'
declare module '@fontsource-variable/hanken-grotesk'
declare module '@fontsource-variable/jetbrains-mono'

/** App version injected from package.json at build time (see vite.config.ts). */
declare const __APP_VERSION__: string

/* nspell ships no types (its package.json has no `types` field and it is CJS).
   Only the two methods the spell checker calls are declared — widen this if
   more are ever needed rather than reaching for `any` at the call site. */
declare module 'nspell' {
  interface NSpellInstance {
    /** Is the word spelled correctly? Case- and affix-aware. */
    correct(word: string): boolean
    /** Ranked alternatives. The expensive call — one clicked word at a time. */
    suggest(word: string): string[]
  }
  function nspell(aff: string, dic: string): NSpellInstance
  export default nspell
  export type { NSpellInstance }
}
