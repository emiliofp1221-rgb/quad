/* Accessible names for the icon-only buttons in repeated rows (item #85).
 *
 * Each icon button in a list row used to be named by its verb alone
 * ("Delete", "Edit"…), so a screen reader's buttons list showed N identical
 * entries and voice control couldn't target one. The name now starts with the
 * same verb (label-in-name, WCAG 2.5.3: the tooltip word stays first) and then
 * names the row. An empty row name falls back to a noun, never "Delete " or
 * "Delete undefined".
 *
 * Pure module with no Supabase import, so specs can load it. The copywriter
 * owns the words. */

type Name = string | null | undefined

/** "<verb> <name>", or "<verb> <fallback>" when the name is blank. */
export function rowActionName(verb: string, name: Name, fallback: string): string {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  return `${verb} ${n || fallback}`
}

/** Activity / honor entries on Profile. */
export const ENTRY_ROW_NAMES = {
  fallback: { activity: 'activity', honor: 'honor' } as const,
  moveUp: (title: Name, kind: 'activity' | 'honor') => rowActionName('Move up', title, ENTRY_ROW_NAMES.fallback[kind]),
  moveDown: (title: Name, kind: 'activity' | 'honor') =>
    rowActionName('Move down', title, ENTRY_ROW_NAMES.fallback[kind]),
  edit: (title: Name, kind: 'activity' | 'honor') => rowActionName('Edit', title, ENTRY_ROW_NAMES.fallback[kind]),
  remove: (title: Name, kind: 'activity' | 'honor') => rowActionName('Delete', title, ENTRY_ROW_NAMES.fallback[kind]),
}

/** Test-score rows on Profile. The row is named by its test, AP subject and
 * score as shown ("SAT 1450", "AP Biology 5"), so two sittings of one test
 * still get different names. */
export const SCORE_ROW_NAMES = {
  fallback: 'test score',
  label: (test: Name, subject: Name, score: Name) =>
    [test, subject, score === '—' ? null : score]
      .map((p) => (typeof p === 'string' ? p.trim() : ''))
      .filter(Boolean)
      .join(' '),
  edit: (test: Name, subject: Name, score: Name) =>
    rowActionName('Edit', SCORE_ROW_NAMES.label(test, subject, score), SCORE_ROW_NAMES.fallback),
  remove: (test: Name, subject: Name, score: Name) =>
    rowActionName('Delete', SCORE_ROW_NAMES.label(test, subject, score), SCORE_ROW_NAMES.fallback),
}

/** Recommender cards on Materials. */
export const RECOMMENDER_ROW_NAMES = {
  fallback: 'recommender',
  edit: (name: Name) => rowActionName('Edit', name, RECOMMENDER_ROW_NAMES.fallback),
  remove: (name: Name) => rowActionName('Delete', name, RECOMMENDER_ROW_NAMES.fallback),
}

/** Document rows in the Materials vault. */
export const DOCUMENT_ROW_NAMES = {
  fallback: 'document',
  open: (name: Name) => rowActionName('Open', name, DOCUMENT_ROW_NAMES.fallback),
  remove: (name: Name) => rowActionName('Delete', name, DOCUMENT_ROW_NAMES.fallback),
}

/** Comment cards (essay workbench and CommentThread), named by their author. */
export const COMMENT_ROW_NAMES = {
  fallback: 'comment',
  of: (author: Name) => {
    const a = typeof author === 'string' ? author.replace(/\s+/g, ' ').trim() : ''
    return a ? `comment from ${a}` : COMMENT_ROW_NAMES.fallback
  },
  reply: (author: Name) => `Reply to ${COMMENT_ROW_NAMES.of(author)}`,
  resolve: (author: Name) => `Resolve ${COMMENT_ROW_NAMES.of(author)}`,
  reopen: (author: Name) => `Reopen ${COMMENT_ROW_NAMES.of(author)}`,
  remove: (author: Name) => `Delete ${COMMENT_ROW_NAMES.of(author)}`,
}
