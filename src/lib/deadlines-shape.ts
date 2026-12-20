/* The shape of a dated thing — the half of the deadline layer that touches
   nothing.

   Split out of ./deadlines for the same reason ./caseload-signals was split out
   of ./caseload: `deadlines.ts` imports the browser supabase client, which
   throws at import time outside Vite, so none of the rules below could be
   tested. They are the rules most worth testing — what a day collapses to, and
   which kinds the calendar is allowed to delete. `deadlines.ts` re-exports this
   module wholesale, so `from './deadlines'` still works everywhere. */

import { plural, spell } from './brief-copy'
import { TEST_DATE_LABEL, TEST_KIND_LABELS } from './sat-copy'
import type { ListSchool, TestScore, WsEvent } from './types'

export type DeadlineKind =
  | 'round' | 'requirement' | 'task' | 'event' | 'scholarship' | 'essay' | 'test'

export interface DatedItem {
  /** Prefixed, unique across kinds — safe as a React key. */
  id: string
  /** The underlying row's uuid, unprefixed. Needed to mutate the source row. */
  rowId: string
  date: string
  title: string
  kind: DeadlineKind
  schoolId?: string | null
  schoolName?: string | null
  assignedTo?: string | null
  done?: boolean
  link: string
  eventKind?: WsEvent['kind']
}

/**
 * Where to-dos and calendar dates live now. Tasks and Calendar were merged
 * into the Planner; the old /app/tasks and /app/calendar routes only redirect
 * here (App.tsx) so stored notification links still resolve. Every live link
 * uses these, so the person lands under the highlighted "Planner" tab.
 * PlannerPage reads `?view=` when it mounts.
 */
export const PLANNER_LINKS = {
  todos: '/app/planner?view=todos',
  month: '/app/planner?view=month',
} as const

/* The Planner's Schedule view (#28). Its empty state promises "add a date",
   so the same screen carries the button that does it. Someone who can't edit
   planning gets neither the button nor the instruction. */
export const SCHEDULE_COPY = {
  add: 'Add a date',
  emptyTitle: 'A clear calendar',
  emptyEditable:
    'Set application rounds on your schools, or add a date, and everything with a deadline shows up here.',
  emptyReadOnly:
    'Application deadlines, test dates and other dated plans show up here as soon as someone adds them.',
} as const

export const KIND_LABEL: Record<DeadlineKind, string> = {
  round: 'App deadline',
  requirement: 'Requirement',
  task: 'Task',
  event: 'Event',
  scholarship: 'Scholarship',
  essay: 'Essay',
  // A planned test_scores row (#182): the student's own plan, so it says so.
  test: TEST_DATE_LABEL.planned,
}

/** The sheet's tag colour per kind. Shared so the Planner's schedule, the
 *  month grid and the day sheet cannot drift into three vocabularies. */
export const KIND_TAG: Record<DeadlineKind, string> = {
  round: 'tag-clay',
  requirement: 'tag-sun',
  task: 'tag-sky',
  event: 'tag-ivy',
  scholarship: 'tag-plum',
  // Ink on paper, and deliberately the quietest of the six: an essay date is a
  // target the student chose for themselves, not a deadline a school set.
  essay: 'tag-stone',
  // The same ivy as an event of type "Test date", so a test date looks the same
  // whichever screen it was entered on (#182).
  test: 'tag-ivy',
}

/** The same six kinds as a colour, for the month grid's entry rules. */
export const KIND_COLOR: Record<DeadlineKind, string> = {
  round: 'var(--clay-500)',
  requirement: 'var(--sun-700)',
  task: 'var(--sky-500)',
  event: 'var(--ivy-600)',
  scholarship: 'var(--plum)',
  essay: 'var(--stone-600)',
  test: 'var(--ivy-600)',
}

/**
 * `events.kind` — the calendar's own five flavours, and the one word for each.
 * The Add a date dialog's Type picker builds its options from this record, in
 * this order (the default, `other`, first), so the word a person picks is the
 * word the Planner shows (#114). Change a word here and both follow.
 */
export const EVENT_KIND_LABEL: Record<WsEvent['kind'], string> = {
  other: 'Event',
  deadline: 'Deadline',
  test: 'Test date',
  visit: 'Campus visit',
  aid: 'Financial aid',
}

/** What this thing IS, in one phrase. An event says which flavour it is. */
export function itemLabel(it: DatedItem): string {
  if (it.kind === 'event' && it.eventKind) return EVENT_KIND_LABEL[it.eventKind]
  return KIND_LABEL[it.kind]
}

/**
 * Only ONE of the six dated kinds is the calendar's own row: an `events` row,
 * created by "Add to calendar". The other five are PROJECTIONS of rows that
 * live somewhere else and mean something else there —
 *
 *   round        a `list_schools.round_date`; deleting it means clearing a
 *                school's application deadline (or deleting the school)
 *   requirement  a `requirements` checklist item on a school's application
 *   task         a `tasks` row on the to-do board, which already deletes there
 *   scholarship  a `scholarships` row in the finance module
 *   essay        an `essays.due_date` — a target the student set on a piece of
 *                writing; clearing it here would be reachable from a grid cell,
 *                and deleting the row would destroy the essay itself
 *
 * so a Delete on the calendar grid would silently destroy a school's
 * application plan, a checklist, a to-do, a money record or a draft. Each of
 * those rows is deletable from the page that owns it; the calendar only offers
 * to remove what the calendar made. `it.link` already points at the owning page.
 */
export function isCalendarEvent(it: DatedItem): boolean {
  return it.kind === 'event'
}

/* ---------- planned test dates (#182) ---------- */

/** The columns a test score contributes to the stream — never its scores. */
export type PlannedTestRow = Pick<TestScore, 'id' | 'kind' | 'subject' | 'test_date' | 'planned'>

/** "SAT", or "AP Biology" for an AP with a subject. */
function plannedTestTitle(r: PlannedTestRow): string {
  const label = TEST_KIND_LABELS[r.kind]
  const subject = r.kind === 'ap' ? r.subject.trim() : ''
  return subject ? `${label} ${subject}` : label
}

/** Lower-case words of a title: letters and digits, split on everything else. */
function words(title: string): string[] {
  return title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/**
 * Does this event already stand for the planned test? Same day, type "Test
 * date", and its title names the test as a whole word ("PSAT" is not "SAT",
 * "Practice test" is not "ACT"). For an AP with a subject, the title must also
 * contain the subject. Plain string checks only: the subject is user text, so
 * no pattern is built from it.
 */
function eventNamesTest(ev: DatedItem, r: PlannedTestRow): boolean {
  if (ev.kind !== 'event' || ev.eventKind !== 'test' || ev.date !== r.test_date) return false
  if (!words(ev.title).includes(TEST_KIND_LABELS[r.kind].toLowerCase())) return false
  const subject = r.kind === 'ap' ? r.subject.trim().toLowerCase() : ''
  return !subject || ev.title.toLowerCase().includes(subject)
}

/**
 * A student's planned tests as dated items, for Planner and Calendar only
 * (#182). The rules live here, not in the query, so node specs pin them:
 *
 *   - only planned rows with a test date of today or later. A planned test
 *     whose day has passed is dropped, never "late": it can't reach Planner's
 *     "Slipped past", Calendar's overdue list or any brief count.
 *   - read-only: `done` is never set and the row links to Profile, where the
 *     test is edited. DatedRow offers Edit/Remove only to `events` rows.
 *   - a same-day event of type "Test date" naming the same test wins, because
 *     it is the editable one.
 *   - same-day tests keep a row each (collapseDay folds only rounds).
 */
export function plannedTestItems(
  rows: PlannedTestRow[],
  events: DatedItem[],
  today: string,
): DatedItem[] {
  const out: DatedItem[] = []
  for (const r of rows) {
    if (r.planned !== true || !r.test_date || r.test_date < today) continue
    if (events.some((ev) => eventNamesTest(ev, r))) continue
    out.push({
      id: `test-${r.id}`,
      rowId: r.id,
      date: r.test_date,
      title: plannedTestTitle(r),
      kind: 'test',
      link: '/app/profile',
    })
  }
  return out
}

/**
 * The same date rule at render time: a page left open past midnight must not
 * move yesterday's planned test into "Slipped past". Only 'test' items go.
 */
export function dropPastPlannedTests(items: DatedItem[], today: string): DatedItem[] {
  return items.filter((it) => it.kind !== 'test' || it.date >= today)
}

/**
 * The plural noun the day sheet uses for a borrowed (read-only) kind, as in
 * "Tasks belong to…". A planned test borrows the event's own word, "test
 * dates", so the sheet never reads "test date (planned)s".
 */
export function borrowedNoun(it: DatedItem): string {
  const label = it.kind === 'test' ? EVENT_KIND_LABEL.test : KIND_LABEL[it.kind]
  return `${label.toLowerCase()}s`
}

/* ---------- the day-collapse rule ---------- */

/** One line on a day. Either a single dated item, or a stand-in for several. */
export interface DayEntry {
  key: string
  /** Prose label, for lists with room to breathe. */
  title: string
  /** Tight label, for a month-grid cell ~90px wide. */
  short: string
  /** Secondary line — school name, or which schools a collapsed line covers. */
  sub: string
  kind: DeadlineKind
  link: string
  done: boolean
  /** True when this one line stands in for several application rounds. */
  collapsed: boolean
  /** What the line represents: one item, or all of the collapsed ones. */
  items: DatedItem[]
}

/** Above this many application rounds on one date, they become a single line. */
const COLLAPSE_AT = 2

/**
 * Nine schools sharing November 1 is ONE line, not nine — the rule the Planner
 * was built around (v0.27.0). Only application rounds collapse: they are the
 * kind that arrives in identical piles, and their titles differ by school name
 * alone. Everything else keeps its own line, because a task and a test date on
 * the same day are genuinely two different things to know about — and an essay
 * a student chose to date is the last thing to fold into a pile of school
 * deadlines.
 *
 * The collapsed line is a summary, not a hiding place — callers expand it
 * (`entry.items`) on click, and the day sheet always lists every item.
 */
export function collapseDay(list: DatedItem[]): DayEntry[] {
  const rounds = list.filter((i) => i.kind === 'round')
  const rest = list.filter((i) => i.kind !== 'round')
  const out: DayEntry[] = []

  if (rounds.length > COLLAPSE_AT) {
    const lead = rounds
      .map((r) => r.schoolName)
      .filter((n): n is string => !!n)
      .slice(0, 2)
    const others = rounds.length - lead.length
    out.push({
      key: `${rounds[0].date}-rounds`,
      title: `${spell(rounds.length)} applications close`,
      short: `${rounds.length} app deadlines`,
      sub: lead.length
        ? others > 0
          ? `${lead.join(', ')} and ${plural(others, 'more', 'more')}`
          : lead.join(' and ')
        : plural(rounds.length, 'school'),
      kind: 'round',
      link: '/app/schools',
      done: rounds.every((r) => !!r.done),
      collapsed: true,
      items: rounds,
    })
  } else {
    for (const r of rounds) out.push(single(r))
  }
  for (const r of rest) out.push(single(r))
  return out
}

function single(it: DatedItem): DayEntry {
  return {
    key: it.id,
    title: it.title,
    // A round's title already carries the school name and the round; in a grid
    // cell the school alone is the legible half.
    short: it.kind === 'round' ? (it.schoolName ?? it.title) : it.title,
    sub: it.kind === 'round' ? '' : (it.schoolName ?? ''),
    kind: it.kind,
    link: it.link,
    done: !!it.done,
    collapsed: false,
    items: [it],
  }
}

/** Schools that claim an Early Decision round — more than one is a conflict. */
export function edConflicts(schools: ListSchool[]): ListSchool[] {
  return schools.filter((s) => s.round === 'ed')
}
