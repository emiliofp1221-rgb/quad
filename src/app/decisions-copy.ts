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

export const outcomeLabel = (o: Outcome) => OUTCOMES.find((x) => x.value === o)!.label

/** The word after "<School> · " on a Decisions row. */
export function decisionRowStatus(outcome: Decision['outcome'], appStatus: ListSchool['app_status']): string {
  if (outcome && PENDING_OUTCOMES.has(outcome)) return outcomeLabel(outcome).toLowerCase()
  if (outcome) return 'decided'
  return appStatus === 'submitted' ? 'submitted' : 'decided'
}

/** Order of the student file's decisions line: outcomes that need the counselor come first (#121). */
export const FILE_LINE_ORDER: Outcome[] = ['deferred', 'waitlisted', 'denied', 'accepted']

/** Counts per outcome, in FILE_LINE_ORDER, leaving out zero counts and rows with no outcome. */
export function countOutcomes(rows: Array<{ outcome: Decision['outcome'] }>): Array<{ outcome: Outcome; n: number }> {
  return FILE_LINE_ORDER.map((outcome) => ({ outcome, n: rows.filter((r) => r.outcome === outcome).length })).filter(
    (p) => p.n > 0,
  )
}

/** Words for outcomes outside the Decisions page (#121). The copywriter owns these. */
export const DECISION_COPY = {
  /** The student file's line, e.g. "Decisions: 1 deferred, 1 accepted". */
  fileLine: (parts: Array<{ outcome: Outcome; n: number }>) =>
    `Decisions: ${parts.map((p) => `${p.n} ${outcomeLabel(p.outcome).toLowerCase()}`).join(', ')}`,
  /** Activity summary after the actor's name. Accepted keeps its existing words. */
  activity: (outcome: Outcome, school: string) =>
    outcome === 'accepted' ? `got into ${school} 🎉` : `marked ${school} as ${outcomeLabel(outcome).toLowerCase()}`,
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
