/**
 * How Quad counts essay feedback (#136). No Supabase import, so specs can load it.
 *
 * One scope for "open feedback", ruled by the architect on #136, so a number on
 * the Essays list or Today is never larger than the Feedback rail it leads to.
 * A row counts when all four hold:
 *   1. it is a root thread (replies never count: resolving acts on the root);
 *   2. it is open;
 *   3. it is on the open version (or has no version: legacy rows show on all);
 *   4. I can see it (shared, or written by me).
 * Any kind (comment or suggestion), any tag, anchored or not.
 *
 * "New" feedback has its own, wider scope on purpose: it answers "what arrived
 * since I last looked", so replies and every version count.
 */
import type { Comment, EssayDraft } from './types'

type OpenRow = Pick<Comment, 'parent_id' | 'status' | 'draft_id' | 'visibility' | 'author_id'>
type UnreadRow = Pick<Comment, 'visibility' | 'author_id' | 'created_at'>

export type OpenFeedbackScope = {
  /** The version the essay page opens on (see openVersionId); null when the essay has none. */
  draftId: string | null | undefined
  userId: string | null | undefined
}

export function isOpenFeedback(c: OpenRow, { draftId, userId }: OpenFeedbackScope): boolean {
  return (
    c.parent_id == null &&
    c.status === 'open' &&
    (c.draft_id == null || c.draft_id === draftId) &&
    (c.visibility === 'shared' || (!!userId && c.author_id === userId))
  )
}

/** The open feedback the Feedback rail shows for one essay. Callers take `.length`. */
export function openFeedback<T extends OpenRow>(comments: readonly T[], scope: OpenFeedbackScope): T[] {
  return comments.filter((c) => isOpenFeedback(c, scope))
}

/** Feedback by someone else, visible to me, written after I last looked (null: never looked). */
export function unreadFeedback<T extends UnreadRow>(
  comments: readonly T[],
  { userId, lastViewed }: { userId: string | null | undefined; lastViewed: string | null | undefined },
): T[] {
  return comments.filter(
    (c) =>
      c.visibility === 'shared' &&
      c.author_id !== userId &&
      (!lastViewed || c.created_at > lastViewed),
  )
}

/**
 * The version the essay page opens on, without a `?v=` link: the essay's active
 * version if it is live, else the first live version by number, else none.
 * Same rule as the workbench's version picker.
 */
export function openVersionId(
  activeDraftId: string | null | undefined,
  drafts: ReadonlyArray<Pick<EssayDraft, 'id' | 'frozen' | 'draft_number'>>,
): string | null {
  const live = drafts.filter((d) => !d.frozen).sort((a, b) => a.draft_number - b.draft_number)
  if (activeDraftId && live.some((d) => d.id === activeDraftId)) return activeDraftId
  return live[0]?.id ?? null
}
