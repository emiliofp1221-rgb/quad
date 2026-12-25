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

/** "<row>, <details>. This can’t be undone." Blank details are left out. */
const namedRow = (name: string, details: Name[]) =>
  `${[name, ...details].map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean).join(', ')}. This can’t be undone.`

/** Deleting a class or a test score on Profile (#217): the confirm and what is
 * said afterwards. The message names the row plus what tells it apart from one
 * of the same name: a class's grade and term, a score's date, "Goal" when planned. */
export const PROFILE_DELETE_COPY = {
  removed: 'Removed',
  course: {
    title: 'Delete this class?',
    message: (name: string, gradeLevel: number | null, term: Name) =>
      namedRow(name.trim() || 'Untitled class', [gradeLevel != null ? `Grade ${gradeLevel}` : null, term]),
    failed: 'We couldn’t delete that class. Reload the page and try again.',
  },
  score: {
    title: 'Delete this test score?',
    /** `label` is SCORE_ROW_NAMES.label(…), so the dialog and the button agree. */
    message: (label: string, planned: boolean, date: Name) => namedRow(label, [planned ? 'Goal' : null, date]),
    failed: 'We couldn’t delete that test score. Reload the page and try again.',
  },
} as const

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

/** Longest comment excerpt in a button name, in characters (item #89). */
const COMMENT_EXCERPT_MAX = 40

/** The comment's text, whitespace collapsed and trimmed, cut to
 * COMMENT_EXCERPT_MAX on a word where it can (else on a whole character, so an
 * emoji is never split), with "…" when cut. Blank gives ''. */
function commentExcerpt(body: Name): string {
  const t = typeof body === 'string' ? body.replace(/\s+/g, ' ').trim() : ''
  const chars = Array.from(t)
  if (chars.length <= COMMENT_EXCERPT_MAX) return t
  const head = chars.slice(0, COMMENT_EXCERPT_MAX + 1).join('')
  const space = head.lastIndexOf(' ')
  const kept = space > 0 ? head.slice(0, space) : chars.slice(0, COMMENT_EXCERPT_MAX).join('')
  return `${kept.trimEnd()}…`
}

/** Joins #85's name and the excerpt. The copywriter changes the format here. */
function withExcerpt(name: string, body: Name): string {
  const e = commentExcerpt(body)
  return e ? `${name}: “${e}”` : name
}

/** Comment cards (essay workbench and CommentThread), named by their author
 * and, when it has one, a short excerpt of the text the card shows (#89), so
 * several comments by one author get different names. */
export const COMMENT_ROW_NAMES = {
  fallback: 'comment',
  excerptMax: COMMENT_EXCERPT_MAX,
  excerpt: commentExcerpt,
  of: (author: Name) => {
    const a = typeof author === 'string' ? author.replace(/\s+/g, ' ').trim() : ''
    return a ? `comment from ${a}` : COMMENT_ROW_NAMES.fallback
  },
  reply: (author: Name, body?: Name) => withExcerpt(`Reply to ${COMMENT_ROW_NAMES.of(author)}`, body),
  resolve: (author: Name, body?: Name) => withExcerpt(`Resolve ${COMMENT_ROW_NAMES.of(author)}`, body),
  reopen: (author: Name, body?: Name) => withExcerpt(`Reopen ${COMMENT_ROW_NAMES.of(author)}`, body),
  // Suggestion cards sit under "Suggested edits", so they are named as one.
  ofEdit: (author: Name) => {
    const a = typeof author === 'string' ? author.replace(/\s+/g, ' ').trim() : ''
    return a ? `suggested edit from ${a}` : 'suggested edit'
  },
  // Suggestion cards in the essay workbench (#140): body is the text the card shows.
  accept: (author: Name, body?: Name) => withExcerpt(`Accept ${COMMENT_ROW_NAMES.ofEdit(author)}`, body),
  pass: (author: Name, body?: Name) => withExcerpt(`Pass on ${COMMENT_ROW_NAMES.ofEdit(author)}`, body),
  remove: (author: Name, body?: Name) => withExcerpt(`Delete ${COMMENT_ROW_NAMES.of(author)}`, body),
}

/** The essay workbench's Discussion list (#200). A general comment can be
 * settled, so these say "open" and what Clear keeps: Clear deletes only the
 * open comments the list is showing, never one in the settled fold. */
export const DISCUSSION_COPY = {
  clearMessage:
    'The open discussion comments shown here, and their replies, will be permanently deleted. Settled comments, inline comments and suggested edits are kept.',
  clearTip: 'Delete open discussion comments',
  empty: 'No open discussion.',
} as const
