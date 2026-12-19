import { atLeast, effectivePerm } from './permissions'
import type { WorkspaceMember } from './types'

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
