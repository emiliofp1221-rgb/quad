/**
 * Names for landmarks and controls that exist only for assistive tech or the
 * keyboard (#138). Kept here, with no Supabase import, so specs can assert the
 * constant instead of literal words.
 */
export const A11Y_COPY = {
  /** The first stop on every /app page: jumps past the masthead to the page. */
  skipToContent: 'Skip to content',
  /** The essay editor's name when the essay has no title yet. */
  essayTextFallback: 'Essay text',
  /** The comment composer's private toggle: one name in both states, with aria-pressed. */
  privateNote: 'Private note',
} as const

/** The essay editor's accessible name: its title, else the fallback. */
export function essayEditorName(title: string | null | undefined): string {
  const t = (title ?? '').trim()
  return t || A11Y_COPY.essayTextFallback
}
