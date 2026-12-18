/**
 * What people read for the two SAT sections: the digital SAT score report's
 * names (since 2024). The data stays in section1 / section2 and the
 * superscore's `ebrw` / `math`; only the words change.
 *
 * No imports, so specs can load it in node (supabase.ts reads
 * `import.meta.env` and throws outside Vite).
 */
export const SAT_SECTION_LABELS = {
  readingWriting: 'Reading and Writing',
  math: 'Math',
} as const
