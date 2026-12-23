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
import { cap, spell } from '../lib/brief-copy'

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

/** Order of the Decisions fact on the student's Today desk: good news first (#127). */
export const DESK_ORDER: Outcome[] = ['accepted', 'deferred', 'waitlisted', 'denied']

/** Counts per outcome, in `order` (FILE_LINE_ORDER by default), leaving out zero counts and rows with no outcome. */
export function countOutcomes(
  rows: Array<{ outcome: Decision['outcome'] }>,
  order: Outcome[] = FILE_LINE_ORDER,
): Array<{ outcome: Outcome; n: number }> {
  return order.map((outcome) => ({ outcome, n: rows.filter((r) => r.outcome === outcome).length })).filter(
    (p) => p.n > 0,
  )
}

/** The Decisions fact in Today's "The rest of the desk" (#127). The copywriter owns these. */
export const DESK_DECISIONS = {
  /** Outcomes recorded, e.g. "one accepted · one deferred". Numbers spelled, as the desk's other facts. */
  counted: (parts: Array<{ outcome: Outcome; n: number }>) =>
    parts.map((p) => `${spell(p.n)} ${outcomeLabel(p.outcome).toLowerCase()}`).join(' · '),
  /** No outcome yet, and a round date still ahead. */
  quietSoon: 'quiet until answers arrive',
  /** No outcome yet, and no round date ahead. */
  quietSpring: 'quiet until spring',
} as const

/** One deferred or waitlisted school on a caseload row (#163). `school` is null when the caller can't read the school's name. */
export interface PendingOutcome {
  outcome: Outcome
  school: string | null
}

/**
 * A counselor's words for a student who was deferred or waitlisted (#163).
 * The copywriter owns these. `reason` is the ONE per-student text: the
 * Students label (through triageFor) and the Today brief both use it, so the
 * two read the same. Nothing here may say a student has no deferral: a
 * counselor who can't read Decisions gets no words at all.
 */
export const PENDING_OUTCOME_COPY = {
  /** "deferred at Michigan" for one school with a known name; otherwise counts, e.g. "2 deferred, 1 waitlisted". */
  reason: (pending: PendingOutcome[]): string => {
    if (pending.length === 1 && pending[0].school) {
      return `${outcomeLabel(pending[0].outcome).toLowerCase()} at ${pending[0].school}`
    }
    return countOutcomes(pending, FILE_LINE_ORDER)
      .map((p) => `${p.n} ${outcomeLabel(p.outcome).toLowerCase()}`)
      .join(', ')
  },
  /** Today's people lane: up to two named students, then "and N others". `who` is each student's first name. */
  today: (named: Array<{ who: string; reason: string }>, total: number): string => {
    const parts = named.map((n) => `${n.who} (${n.reason})`)
    const rest = total - named.length
    if (rest > 0) parts.push(`${spell(rest)} ${rest === 1 ? 'other' : 'others'}`)
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
    return `Still waiting on a final answer: ${list}.`
  },
  /** Today's deck when nobody leads, the queue is clear and no deadline is soon. Never a win. */
  deck: (n: number): string =>
    `Your queue is clear. ${cap(spell(n))} ${n === 1 ? 'student was' : 'students were'} deferred or waitlisted.`,
} as const

/** Words for outcomes outside the Decisions page (#121). The copywriter owns these. */
export const DECISION_COPY = {
  /** The student file's line, e.g. "Decisions: 1 deferred, 1 accepted". */
  fileLine: (parts: Array<{ outcome: Outcome; n: number }>) =>
    `Decisions: ${parts.map((p) => `${p.n} ${outcomeLabel(p.outcome).toLowerCase()}`).join(', ')}`,
  /** Activity summary after the actor's name. Accepted keeps its existing words. */
  activity: (outcome: Outcome, school: string) =>
    outcome === 'accepted' ? `got into ${school} 🎉` : `marked ${school} as ${outcomeLabel(outcome).toLowerCase()}`,
  /* The school page's read-only decision line under Status (#126). The outcome
     label is rendered in <strong> between schoolOutcomePrefix and the full stop. */
  schoolOutcomePrefix: 'Decision: ',
  noDecisionYet: 'No decision yet.',
  /** Visible link text when no outcome is saved; the accessible name adds linkSchool. */
  recordLink: 'Record it in Decisions',
  /** Visible link text when an outcome is saved. */
  changeLink: 'Change it in Decisions',
  /** Visually hidden after the link text, so the name says which school. */
  linkSchool: (school: string) => `, ${school}`,
  /** Field help under the locked Status select. */
  statusLocked: 'Set by your decision in Decisions.',
  /**
   * Bell titles for a decision (#131). `student` is always the workspace's
   * student, never the person who pressed the button, so the line reads the
   * same for an adult and for the student. A missing name falls back to
   * `noticeNoName`. Deferred, waitlisted and denied (#153) are neutral: no
   * emoji, and only advisors get them (outcomeNoticeRecipients).
   */
  notice: (event: DecisionNotice, student: string | null | undefined, school: string) =>
    NOTICE_WORDS[event](student?.trim() || DECISION_NOTICE_NO_NAME, school),
  /** Toast when a write to `decisions` fails (same words as before #155). */
  saveFailed: 'Could not save',
  /* Where the enrollment tasks are (#198): Planner, under To-dos. There is no
     Tasks page, and "the board" means Notes. */
  /** Toast after "Commit to <school>". */
  committedToast: 'Committed! The enrollment checklist is in Planner, under To-dos.',
  /** Body of the commit notice. Parents and counselors read it too, so never "your to-dos". */
  committedNoticeBody: 'The enrollment checklist is in Planner, under To-dos.',
  /** The un-commit dialog's message. */
  uncommitMessage: (school: string) =>
    `This clears your commitment and removes the enrollment tasks that were added for ${school}. Anything you’ve already checked off stays in Planner, under To-dos, and you can commit again anytime.`,
}

export type DecisionNotice = Outcome | 'committed'

/** Who the bell line names when the student's name is unknown. */
export const DECISION_NOTICE_NO_NAME = 'A student'

const NOTICE_WORDS: Record<DecisionNotice, (who: string, school: string) => string> = {
  accepted: (who, school) => `${who} was accepted at ${school} 🎉`,
  committed: (who, school) => `${who} committed to ${school} 🎓`,
  deferred: (who, school) => `${who} was deferred at ${school}`,
  waitlisted: (who, school) => `${who} was waitlisted at ${school}`,
  denied: (who, school) => `${who} was denied by ${school}`,
}

/**
 * The status the school page shows when an outcome is saved (#126): what
 * appStatusForOutcome would write, else the stored one. Accepted/Denied give
 * 'decided'; Deferred/Waitlisted give the stored status, with 'decided' read
 * as 'submitted'. Built on appStatusForOutcome so the page and Decisions agree.
 */
export const statusShownForOutcome = (o: Outcome, s: ListSchool['app_status']): ListSchool['app_status'] =>
  appStatusForOutcome(o, s) ?? s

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
