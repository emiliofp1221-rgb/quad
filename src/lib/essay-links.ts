/**
 * Links into an essay. No Supabase import, so the brief (and its specs) can use it.
 *
 * `#feedback` opens the essay with its Feedback panel in view and focused (#135):
 * Today's people action and the comment / suggestion notifications use it, so a
 * phone doesn't land a screen above the comments.
 */
export const FEEDBACK_HASH = 'feedback'

/** The Essays list, where each essay row shows its own feedback count (#136). */
export const ESSAYS_PATH = '/app/essays'

/** /app/essays/<id>#feedback. `query` (e.g. "v=<draft>") is kept before the hash. */
export function essayFeedbackPath(essayId: string, query?: string): string {
  return `/app/essays/${essayId}${query ? `?${query}` : ''}#${FEEDBACK_HASH}`
}
