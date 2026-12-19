import { atLeast, effectivePerm } from './permissions'
import type { Decision, WorkspaceMember } from './types'

/**
 * Who may hear about a decision (an outcome or a commitment) in the bell (#154).
 *
 * The same rule activity_select applies to 'decision' rows: only members whose
 * Decisions access is at least 'view'. A member the student kept out of
 * Decisions must not learn outcomes from a notification instead. Every bell
 * line about decisions builds its recipients here, never from `members` directly.
 */
export function decisionRecipients(members: ReadonlyArray<Pick<WorkspaceMember, 'user_id' | 'role' | 'perms'>>): string[] {
  return members.filter((m) => atLeast(effectivePerm(m, 'decisions'), 'view')).map((m) => m.user_id)
}

/**
 * Who gets the bell line for an outcome (#153). Accepted goes to everyone who
 * can view Decisions, as before. Deferred, waitlisted and denied go only to the
 * advisors among them (counselors who act on it), never a parent, viewer or
 * teacher. Built on decisionRecipients, so the Decisions check is the same.
 */
export function outcomeNoticeRecipients(
  members: ReadonlyArray<Pick<WorkspaceMember, 'user_id' | 'role' | 'perms'>>,
  outcome: NonNullable<Decision['outcome']>,
): string[] {
  const canView = decisionRecipients(members)
  if (outcome === 'accepted') return canView
  const advisors = new Set(members.filter((m) => m.role === 'advisor').map((m) => m.user_id))
  return canView.filter((id) => advisors.has(id))
}
