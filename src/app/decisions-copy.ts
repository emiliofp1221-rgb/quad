/**
 * Decisions: the outcome buttons and the short status after each school's
 * name ("<School> · submitted"). The copywriter owns these words.
 *
 * A deferral or a waitlist means the school decides later, so those rows read
 * the outcome ("· deferred", "· waitlisted"), never "· decided" (work item
 * #117). The label comes from the saved outcome, so rows stored before that
 * fix as app_status 'decided' still read correctly.
 */
import type { Decision, ListSchool } from '../lib/types'

export type Outcome = NonNullable<Decision['outcome']>

export const OUTCOMES: Array<{ value: Outcome; label: string }> = [
  { value: 'accepted', label: 'Accepted' },
  { value: 'waitlisted', label: 'Waitlisted' },
  { value: 'deferred', label: 'Deferred' },
  { value: 'denied', label: 'Denied' },
]

/** Outcomes where the school has not made its final call yet. */
export const PENDING_OUTCOMES: ReadonlySet<Outcome> = new Set<Outcome>(['deferred', 'waitlisted'])

/**
 * Accessible name of the group holding one school's four outcome buttons, so
 * a screen reader says which school they belong to (work item #122).
 */
export const decisionGroupLabel = (school: string) => `Decision for ${school}`

export const outcomeLabel =(o: Outcome) => OUTCOMES.find((x) => x.value === o)!.label

/** The word after "<School> · " on a Decisions row. */
export function decisionRowStatus(outcome: Decision['outcome'], appStatus: ListSchool['app_status']): string {
  if (outcome && PENDING_OUTCOMES.has(outcome)) return outcomeLabel(outcome).toLowerCase()
  if (outcome) return 'decided'
  return appStatus === 'submitted' ? 'submitted' : 'decided'
}

/**
 * The app_status to write when an outcome is set, or null for no write.
 * Accepted/Denied move the school to 'decided'. Deferred/Waitlisted never
 * write 'decided'; a row already 'decided' (say, Accepted corrected to
 * Deferred) goes back to 'submitted'. Clearing an outcome writes nothing.
 */
export function appStatusForOutcome(
  outcome: Decision['outcome'],
  appStatus: ListSchool['app_status'],
): ListSchool['app_status'] | null {
  if (!outcome) return null
  if (PENDING_OUTCOMES.has(outcome)) return appStatus === 'decided' ? 'submitted' : null
  return appStatus === 'decided' ? null : 'decided'
}
