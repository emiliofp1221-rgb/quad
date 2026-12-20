/**
 * The list-balance rule, decided in one place (#174).
 *
 * Schools turns a concern into its advice line (`listBalance` in schools.ts) and
 * Today's "The list" card picks its closing sentence from the same concern, so
 * the two screens can't disagree about whether a list is balanced. Change a
 * threshold here and both follow.
 *
 * Import-free on purpose: brief.ts and the node specs use it, and schools.ts
 * pulls in the Supabase client.
 */
import type { ListSchool } from './types'

export type BalanceConcern = 'noSafety' | 'reachHeavy' | 'unsorted'

/** The rule. Lists under 4 schools get no concern. */
export function balanceConcern(schools: Pick<ListSchool, 'category'>[]): BalanceConcern | null {
  const total = schools.length
  if (total < 4) return null
  const counts = { reach: 0, target: 0, safety: 0, none: 0 }
  for (const s of schools) counts[s.category ?? 'none']++
  if (counts.safety === 0) return 'noSafety'
  if (counts.reach > counts.target + counts.safety) return 'reachHeavy'
  if (counts.none >= Math.ceil(total / 2)) return 'unsorted'
  return null
}

/** Schools' advice line for each concern. Wording unchanged from schools.ts. */
export const LIST_BALANCE_ADVICE: Record<BalanceConcern, string> = {
  noSafety: 'No safeties yet — most balanced lists have at least one or two.',
  reachHeavy: 'Your list leans heavily toward reaches — consider another target or safety.',
  unsorted: 'Several schools aren’t categorized yet — sorting them keeps the balance readable.',
}

/** Balance advice for the list (a gentle flag, never an alarm), or null. */
export function listBalanceAdvice(schools: Pick<ListSchool, 'category'>[]): string | null {
  const concern = balanceConcern(schools)
  return concern ? LIST_BALANCE_ADVICE[concern] : null
}
