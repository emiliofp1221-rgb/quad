/* Who did it, for each Recent activity row on a student's file (#110). The
   summaries are written actor-less ("added the task …"), so every row is
   prefixed with this label. No Supabase import, so specs can load it. */

export const ACTIVITY_ACTOR_COPY = {
  /** The viewer's own rows. */
  you: 'You',
  /** No actor, someone no longer in this workspace, or a blank profile name. */
  unknown: 'Someone',
} as const

/**
 * Summary for a recommender marked as submitted. The row's actor is whoever
 * marked it, so this starts with a verb like every other summary (words #722).
 */
export function recSubmittedSummary(recommenderName: string): string {
  return `marked ${recommenderName}’s recommendation as submitted`
}

interface MemberLike {
  workspace_id: string
  user_id: string
  profile?: { name?: string | null } | null
}

/**
 * The name that starts an activity row. Names come only from members of
 * `workspaceId`: `members` can still hold the previously opened student's
 * people for a moment, so a row must never take a name from them.
 */
export function activityActorLabel(
  actorId: string | null,
  viewerId: string | null | undefined,
  members: readonly MemberLike[],
  workspaceId: string | null | undefined,
): string {
  if (!actorId || !workspaceId) return ACTIVITY_ACTOR_COPY.unknown
  const m = members.find((x) => x.user_id === actorId && x.workspace_id === workspaceId)
  if (!m) return ACTIVITY_ACTOR_COPY.unknown
  if (actorId === viewerId) return ACTIVITY_ACTOR_COPY.you
  return m.profile?.name?.trim() || ACTIVITY_ACTOR_COPY.unknown
}
