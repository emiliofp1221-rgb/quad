/* The caseload's derived signals — pure, and deliberately free of `./supabase`.

   These were part of caseload.ts until 2026-07-30. They moved because the
   counselor's Morning Brief needs them and brief.ts must stay importable by the
   Playwright specs, which run in node where `import.meta.env` does not exist —
   one `import { supabase }` anywhere in the graph makes the whole module
   unloadable there.

   The split is not cosmetic. `composeCounselorBrief()` kept its own private
   urgency score, computed from `reqs_overdue`; the roster on the same page
   counts `overdue_total ?? reqs_overdue`. Requirements went opt-in, the two
   fields diverged, and one page said "Nobody is behind" four inches above
   "2 PAST DUE · Jordan Reyes · 4d late". Two definitions of "behind" is the
   bug. There is one now, and it lives here.

   caseload.ts re-exports everything below, so every existing import still
   resolves — import from either. */

import type { Role } from './types'
import { PAST_DUE_AGE } from './brief-copy'
import { PENDING_OUTCOMES, PENDING_OUTCOME_COPY, type Outcome, type PendingOutcome } from '../app/decisions-copy'

export interface CaseloadRow {
  workspace_id: string
  workspace_name: string
  grad_year: number | null
  student_id: string
  student_name: string
  student_email: string | null
  my_role: Role
  schools_total: number
  schools_submitted: number
  reqs_total: number
  reqs_done: number
  reqs_overdue: number
  essays_total: number
  essays_not_started: number
  essays_drafting: number
  essays_in_review: number
  essays_final: number
  drafts_awaiting: number
  open_comments: number
  my_pending_requests: number
  tasks_assigned_to_me: number
  next_deadline: string | null
  next_deadline_title: string | null
  last_activity_at: string | null
  /** Null unless the caller has finance access — money is the supporter's business. */
  net_price_total: number | null
  /* ---- migration 20260729000048, and OPTIONAL on purpose ----
     `next_deadline` is filtered to `>= current_date`, so it can never be in the
     past; before these columns existed `reqs_overdue` was the only lateness
     signal, and requirements went opt-in. These count every open commitment
     (schools/requirements/tasks/scholarships) whose date has passed.
     Typed optional so the client degrades to `reqs_overdue` rather than NaN if
     it ships ahead of the migration — see overdueCount(). */
  overdue_total?: number
  overdue_oldest?: string | null
  overdue_title?: string | null
  /* ---- migration 20260730000052, OPTIONAL for the same reason ----
     What `next_deadline` actually is: 'round' | 'requirement' | 'scholarship'.
     It can no longer be a task or a calendar event — a to-do written by a
     counselor used to land in a cell labelled "Next deadline" and escalate the
     student to "watch" through triageFor(). */
  next_deadline_kind?: 'round' | 'requirement' | 'scholarship' | null
  /* ---- migration 20261112000065, OPTIONAL for the same reason ----
     The STUDENT's own last action (activity rows, essay edits, read requests),
     where `last_activity_at` is anyone's, so an adult's comment moved it.
     fetchCaseload() raises it to the student's latest chat message the caller
     can read (student_last_chat_at(), migration 20261218000072, #101).
     Read it through studentLastSeenAt(). */
  student_last_active_at?: string | null
  /* ---- client-side, #163 ----
     The student's deferred and waitlisted schools, merged in by
     withPendingOutcomes() from one decisions query under the caller's RLS.
     Absent when the query failed or returned nothing, and a hidden Decisions
     module returns nothing, so "absent" means "nothing we can read", never
     "no deferrals". Read it through hasPendingOutcome(). */
  pending_outcomes?: PendingOutcome[]
  /* ---- client-side, #169 ----
     How many review_queue() rows this student has for the caller: essays
     asked of me OR awaiting feedback, each counted once, none I've signed
     off. Merged in by withToRead(). Read it through toReadCount(). */
  to_read?: number
}

/** #169: attach each student's review_queue() row count. Adding the caseload
    rpc's drafts_awaiting and my_pending_requests counted one essay twice when
    it was both, and kept counting it after my sign-off; the queue does
    neither. Every row gets a number (0 when the queue has none for it), and
    the input rows are not changed. */
export function withToRead(rows: CaseloadRow[], queue: Array<{ workspace_id: string }>): CaseloadRow[] {
  const byWs = new Map<string, number>()
  for (const q of queue) byWs.set(q.workspace_id, (byWs.get(q.workspace_id) ?? 0) + 1)
  return rows.map((r) => ({ ...r, to_read: byWs.get(r.workspace_id) ?? 0 }))
}

/** #169: the ONE "to read" number for a student, shared by Today's roster
    cell, the Students ESSAYS cell, the "Waiting on me" filter and the to-read
    sort. Before the queue lands (or if it fails) it is 0, the same as the
    "Essays to read" KPI, which is the queue's length. */
export function toReadCount(r: CaseloadRow): number {
  return r.to_read ?? 0
}

/** One row of the #163 decisions query: decisions.select('workspace_id, outcome, list_schools(name)'). */
export interface DecisionOutcomeRow {
  workspace_id: string
  outcome: Outcome | null
  /** Null when the caller can't read the list school. */
  list_schools: { name: string | null } | Array<{ name: string | null }> | null
}

const schoolNameOf = (s: DecisionOutcomeRow['list_schools']): string | null =>
  (Array.isArray(s) ? s[0]?.name : s?.name)?.trim() || null

/** Attach each student's deferred and waitlisted schools (#163). Only
    PENDING_OUTCOMES count; denied, accepted and empty outcomes are dropped.
    A row with no pending outcome is left as it is. */
export function withPendingOutcomes(rows: CaseloadRow[], decisions: DecisionOutcomeRow[]): CaseloadRow[] {
  const byWs = new Map<string, PendingOutcome[]>()
  for (const d of decisions) {
    if (!d.outcome || !PENDING_OUTCOMES.has(d.outcome)) continue
    const list = byWs.get(d.workspace_id) ?? []
    list.push({ outcome: d.outcome, school: schoolNameOf(d.list_schools) })
    byWs.set(d.workspace_id, list)
  }
  return rows.map((r) => {
    const pending = byWs.get(r.workspace_id)
    return pending ? { ...r, pending_outcomes: pending } : r
  })
}

/** #163: the ONE test for "deferred or waitlisted somewhere", shared by
    triageFor() and the counselor brief. Separate from deadlineSoon() (#145). */
export function hasPendingOutcome(r: CaseloadRow): boolean {
  return (r.pending_outcomes ?? []).some((p) => PENDING_OUTCOMES.has(p.outcome))
}

/** The per-student pending-outcome text (#163), or null when there is none. */
export function pendingOutcomeReason(r: CaseloadRow): string | null {
  if (!hasPendingOutcome(r)) return null
  return PENDING_OUTCOME_COPY.reason(r.pending_outcomes!.filter((p) => PENDING_OUTCOMES.has(p.outcome)))
}

/** One row of student_last_chat_at(): the workspace owner's latest chat
    message in a conversation the caller can read. */
export interface StudentChatRow {
  workspace_id: string
  last_chat_at: string | null
}

/** "When was the student last here", for every reader: Last seen, Last active,
    quiet, never-started, the Last seen sort (#101). Falls back to
    `last_activity_at` only when the database predates 000065 and the column is
    absent; null from the database means "no student action" and stays null. */
export function studentLastSeenAt(r: CaseloadRow): string | null {
  return r.student_last_active_at === undefined ? r.last_activity_at : r.student_last_active_at
}

const laterOf = (a: string | null | undefined, b: string | null | undefined): string | null => {
  if (!a) return b ?? null
  if (!b) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

/** Raise each row's student time to the student's latest chat message, from
    student_last_chat_at(). A row with no chat row is left as it is. */
export function withStudentChat(rows: CaseloadRow[], chats: StudentChatRow[]): CaseloadRow[] {
  const byWs = new Map(chats.map((c) => [c.workspace_id, c.last_chat_at]))
  return rows.map((r) => {
    const chat = byWs.get(r.workspace_id)
    if (!chat) return r
    return { ...r, student_last_active_at: laterOf(studentLastSeenAt(r), chat) }
  })
}

export interface ReviewQueueRow {
  essay_id: string
  workspace_id: string
  workspace_name: string
  student_name: string
  title: string
  prompt: string
  kind: 'personal' | 'supplement' | 'scholarship' | 'other' | 'activity'
  word_limit: number | null
  word_count: number
  school_name: string | null
  draft_id: string | null
  draft_number: number | null
  draft_status: 'drafting' | 'awaiting_feedback' | 'feedback_in' | 'final' | null
  /** True when someone asked ME specifically; false for an open call for feedback. */
  requested: boolean
  requested_at: string | null
  requested_note: string | null
  open_comments: number
  last_edited_at: string | null
  due_date: string | null
}

/** Where one review-queue row opens: the essay's review screen, on the draft
    that is waiting when there is one. The one source for this URL: QueueItem
    ("Waiting on you") and the counselor brief's "Read in order" both use it,
    so the brief's first essay and the list's first row can't disagree (#75). */
export function queueItemPath(row: Pick<ReviewQueueRow, 'workspace_id' | 'essay_id' | 'draft_id'>): string {
  return `/app/students/${row.workspace_id}/essay/${row.essay_id}${row.draft_id ? `?v=${row.draft_id}` : ''}`
}

/** One student's Messages (#91). The route adopts the workspace only when the
    user is a member of it, then forwards to /app/chat. */
export function studentChatPath(wsId: string): string {
  return `/app/students/${wsId}/chat`
}

/** One row of student_unread_dm_counts() (#129): unread messages the student
    sent the caller in their direct thread, per workspace. */
export interface StudentUnreadRow { workspace_id: string; unread: number }

/** Today's "Unread messages" rows (#129): advised students with a count above
    0, joined to the caseload by workspace (a count with no caseload row is
    dropped), most unread first, then by name A–Z. */
export function unreadStudents(
  rows: { workspace_id: string; student_name: string | null }[],
  counts: ReadonlyMap<string, number>,
): { workspace_id: string; student_name: string | null; unread: number }[] {
  return rows
    .map((r) => ({ workspace_id: r.workspace_id, student_name: r.student_name, unread: counts.get(r.workspace_id) ?? 0 }))
    .filter((r) => r.unread > 0)
    .sort((a, b) => b.unread - a.unread || (a.student_name ?? '').localeCompare(b.student_name ?? ''))
}

/** One row of caseload_upcoming() (#137): one open deadline (school round,
    requirement or scholarship, the kinds caseload_summary's next_deadline
    counts). The call returns every item due from today to today + 15, plus
    each workspace's first item after that. `considering` is true only for a
    school round the student is still just considering. */
export interface CaseloadUpcomingRow {
  workspace_id: string
  due: string
  title: string
  kind: 'round' | 'requirement' | 'scholarship'
  considering: boolean
}

/** PostgREST cuts any result at 1,000 rows, so a list that must not lose an
    item is read page by page until a page comes back short (#137). */
export const UPCOMING_PAGE_SIZE = 1000

/** Read every page: `getPage(from, to)` (inclusive, as `.range()` takes them)
    is called with consecutive ranges until a page has fewer than `size` rows.
    An error on any page throws, so a partial list is never returned. */
export async function readAllPages<T>(
  getPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  size: number = UPCOMING_PAGE_SIZE,
): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += size) {
    const { data, error } = await getPage(from, from + size - 1)
    if (error) throw error
    const page = data ?? []
    all.push(...page)
    if (page.length < size) return all
  }
}

/** One student's Decisions (#121). Same guard as studentChatPath: a member
    wsId is adopted, then the route forwards to /app/decisions. */
export function studentDecisionsPath(wsId: string): string {
  return `/app/students/${wsId}/decisions`
}

/** One student's Planner To-dos (#152). Same guard as studentChatPath: a
    member wsId is adopted, then the route forwards to the To-dos view. */
export function studentPlannerPath(wsId: string): string {
  return `/app/students/${wsId}/planner`
}

/** The students holding tasks assigned to the caller (#152): most tasks
    first, ties in roster order (the roster's default 'risk' sort). Students
    with none are left out. */
export function taskHolders(rows: CaseloadRow[]): Array<{ row: CaseloadRow; n: number }> {
  return sortCaseload(rows, 'risk')
    .map((row, i) => ({ row, n: row.tasks_assigned_to_me, i }))
    .filter((h) => h.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map(({ row, n }) => ({ row, n }))
}

/* ---------- derived signals ---------- */

export function readinessPct(r: CaseloadRow): number {
  if (!r.reqs_total) return 0
  return Math.round((r.reqs_done / r.reqs_total) * 100)
}

/** True when this student actually tracks a requirement checklist.
    Requirements used to be auto-stamped onto every school, so `reqs_total` was
    always non-zero and `readinessPct()` looked meaningful. They are opt-in now,
    so an untracked student must read "not tracked" — never 0%, which is a
    judgement, and never a top slot in a risk list. */
export function tracksRequirements(r: CaseloadRow): boolean {
  return r.reqs_total > 0
}

/** How far along, without depending on an opt-in checklist: finished essays over
    essays that exist. Null when there is nothing to measure yet — missing data
    stays missing rather than becoming a zero. */
export function essayProgress(r: CaseloadRow): { done: number; total: number; pct: number | null } {
  const done = r.essays_final
  const total = r.essays_total
  return { done, total, pct: total ? Math.round((done / total) * 100) : null }
}

/** Open commitments past their date. Prefers the RPC's requirement-independent
    count and falls back to `reqs_overdue` when the client is running ahead of
    migration 20260729000048. */
export function overdueCount(r: Pick<CaseloadRow, 'reqs_overdue' | 'overdue_total'>): number {
  return r.overdue_total ?? r.reqs_overdue
}

/** Which empty wording the roster's "Next deadline" cell shows, or null when
    there is an upcoming date to show instead. `next_deadline` only ever holds
    a date from today on, so a null on a row that counts as late means
    "nothing upcoming", not "never dated" (#77). Keys ROSTER_NEXT_DEADLINE. */
export function nextDeadlineEmpty(
  r: Pick<CaseloadRow, 'next_deadline' | 'reqs_overdue' | 'overdue_total'>,
): 'noDate' | 'noneUpcoming' | null {
  if (r.next_deadline) return null
  return overdueCount(r) > 0 ? 'noneUpcoming' : 'noDate'
}

/** Days since the OLDEST overdue commitment — how stale the worst of it is. */
export function overdueDaysLate(
  r: Pick<CaseloadRow, 'overdue_oldest'>,
  now = new Date(),
): number | null {
  const d = daysUntil(r.overdue_oldest ?? null, now)
  return d === null ? null : Math.max(0, -d)
}

/** The age column of a counselor Today "Past due" row (#187): `count` late
    items, `age` = days since the oldest (overdueDaysLate). With 2+ items the
    title names a different item than the age, so the age says "oldest". */
export function pastDueAgeLabel(count: number, age: number | null): string {
  if (age === null) return PAST_DUE_AGE.noAge
  return count > 1 ? PAST_DUE_AGE.oldest(age) : PAST_DUE_AGE.one(age)
}

/** `now` is injectable so a brief composed for a fixed date does its date maths
    against that date rather than the wall clock. Defaults to the wall clock, so
    every existing call site is unchanged. */
export function daysUntil(date: string | null, now = new Date()): number | null {
  if (!date) return null
  const ms =
    new Date(`${date}T00:00:00`).getTime() - new Date(now).setHours(0, 0, 0, 0)
  return Math.round(ms / 86_400_000)
}

/** Counselor Today's "Next fourteen days" window, in days from today. */
export const HORIZON_DAYS = 14

/** The single nearest roster next_deadline beyond the 14-day window, for the
    "After that" line under counselor Today's list (#79). Past-due and null
    deadlines can't pass `d > HORIZON_DAYS`; a tie goes to the first row. */
export function nextBeyondHorizon<R extends Pick<CaseloadRow, 'next_deadline'>>(
  rows: R[],
  now = new Date(),
): { row: R; d: number } | null {
  let best: { row: R; d: number } | null = null
  for (const row of rows) {
    const d = daysUntil(row.next_deadline, now)
    if (d === null || d <= HORIZON_DAYS) continue
    if (best === null || d < best.d) best = { row, d }
  }
  return best
}

export function daysSince(ts: string | null, now = new Date()): number | null {
  if (!ts) return null
  return Math.floor((now.getTime() - new Date(ts).getTime()) / 86_400_000)
}

export type RiskLevel = 'none' | 'watch' | 'urgent'

/** The far edge of "deadline soon": three weeks out. Inside a week is urgent. */
export const DEADLINE_SOON_DAYS = 21

/** Open work, as triageFor() judges it: unfinished essays or requirements, or
    schools on the list with no essay started at all. */
export function hasOpenWork(r: CaseloadRow): boolean {
  const openEssays = Math.max(0, r.essays_total - r.essays_final)
  const openReqs = Math.max(0, r.reqs_total - r.reqs_done)
  const nothingStarted = r.essays_total === 0 && r.schools_total > 0
  return openEssays + openReqs > 0 || nothingStarted
}

/** #145 "deadline soon": the next deadline is 8 to 21 days away and there is
    open work. ONE test, shared by triageFor()'s 'watch' deadline branch and the
    counselor brief (deck and roster lane), so they cannot drift apart. */
export function deadlineSoon(r: CaseloadRow, now = new Date()): boolean {
  const d = daysUntil(r.next_deadline, now)
  return d !== null && d > 7 && d <= DEADLINE_SOON_DAYS && hasOpenWork(r)
}

export interface Risk {
  level: RiskLevel
  /** Short enough to sit in a table cell. */
  label: string
  reasons: string[]
}

/** Days of silence before a student is worth a nudge. Deliberately generous —
    students work in bursts, and a roster that cries wolf gets ignored. */
export const QUIET_DAYS = 14

/* Triage for a roster row — the requirement-independent successor to riskFor().
   Ordered so the most actionable reason wins the label: something already late
   beats something merely approaching.

   riskFor() derived "open work" from `reqs_total - reqs_done`. That was sound
   while every school was auto-stamped with a six-item checklist, and it fails
   silently now that requirements are opt-in: with no requirements, openWork is
   always 0, so the deadline branches never fire and a student with nothing
   drafted and a deadline tomorrow reads "On track". This counts unfinished
   ESSAYS as open work too, and treats "nothing started at all" as open. */
export function triageFor(r: CaseloadRow, now = new Date()): Risk {
  const reasons: string[] = []
  let level: RiskLevel = 'none'

  const late = overdueCount(r)
  if (late > 0) {
    level = 'urgent'
    const age = overdueDaysLate(r, now)
    reasons.push(
      age !== null && age > 0
        ? `${late} past due, oldest by ${age}d`
        : `${late} past due`,
    )
  }

  // Unfinished essays are the work that exists whether or not anyone keeps a
  // checklist. A student with no essays at all has everything still ahead.
  const openEssays = Math.max(0, r.essays_total - r.essays_final)
  const openReqs = Math.max(0, r.reqs_total - r.reqs_done)
  const nothingStarted = r.essays_total === 0 && r.schools_total > 0
  const openWork = openEssays + openReqs

  const d = daysUntil(r.next_deadline, now)
  if (d !== null && d <= 7 && hasOpenWork(r)) {
    level = 'urgent'
    reasons.push(
      nothingStarted
        ? `deadline in ${d <= 0 ? 'under a day' : `${d}d`}, nothing started`
        : `deadline in ${d <= 0 ? 'under a day' : `${d}d`} with ${openWork} open`,
    )
  } else if (deadlineSoon(r, now) && level === 'none') {
    level = 'watch'
    reasons.push(`deadline in ${d}d`)
  }

  /* #163: deferred or waitlisted. After every urgent reason, before every
     watch reason, and never above 'watch': Need you stays urgent-only (#145).
     Up to here, an urgent level means every reason is urgent; otherwise the
     only reason can be the watch-level "deadline in Nd", which it outranks. */
  const pending = pendingOutcomeReason(r)
  if (pending) {
    if (level === 'urgent') reasons.push(pending)
    else {
      reasons.unshift(pending)
      level = 'watch'
    }
  }

  /* NO LIST AT ALL IS THE MOST ACTIONABLE STATE THERE IS, and it used to read
     "On track". The check below only caught it when `last_activity_at` was also
     null — so a student who signed in, poked at their profile and never added a
     school looked identical to one who was finished. In August that is the
     biggest bucket on a counselor's roster, and it sorted to the bottom. */
  if (r.schools_total === 0) {
    if (level === 'none') level = 'watch'
    reasons.push(r.essays_total === 0 ? 'nothing started' : 'no schools on the list')
  }

  const quiet = daysSince(studentLastSeenAt(r), now)
  if (quiet !== null && quiet >= QUIET_DAYS) {
    if (level === 'none') level = 'watch'
    reasons.push(`quiet ${quiet}d`)
  }

  return { level, label: reasons[0] ?? 'On track', reasons }
}

/* SUPERSEDED by triageFor() — kept because nothing in Quad gets deleted, and
   because it is the honest record of what the roster judged on before
   requirements became opt-in. Do not wire new callers to it. */
export function riskFor(r: CaseloadRow): Risk {
  const reasons: string[] = []
  let level: RiskLevel = 'none'

  if (r.reqs_overdue > 0) {
    level = 'urgent'
    reasons.push(`${r.reqs_overdue} overdue item${r.reqs_overdue === 1 ? '' : 's'}`)
  }

  const d = daysUntil(r.next_deadline)
  const openWork = r.reqs_total - r.reqs_done
  if (d !== null && d <= 7 && openWork > 0) {
    level = 'urgent'
    reasons.push(`deadline in ${d <= 0 ? 'under a day' : `${d}d`} with ${openWork} open`)
  } else if (d !== null && d <= 21 && openWork > 0 && level === 'none') {
    level = 'watch'
    reasons.push(`deadline in ${d}d`)
  }

  const quiet = daysSince(studentLastSeenAt(r))
  if (quiet !== null && quiet >= QUIET_DAYS) {
    if (level === 'none') level = 'watch'
    reasons.push(`quiet ${quiet}d`)
  } else if (quiet === null && r.reqs_total === 0 && r.schools_total === 0) {
    if (level === 'none') level = 'watch'
    reasons.push('not started')
  }

  return { level, label: reasons[0] ?? 'On track', reasons }
}

/* ---------- roster sorting ---------- */

export type SortKey =
  | 'name'
  | 'readiness'
  | 'deadline'
  | 'risk'
  | 'activity'
  | 'waiting'
  | 'late'

const RISK_RANK: Record<RiskLevel, number> = { urgent: 0, watch: 1, none: 2 }

export function sortCaseload(rows: CaseloadRow[], key: SortKey): CaseloadRow[] {
  const out = [...rows]
  switch (key) {
    case 'name':
      return out.sort((a, b) => a.student_name.localeCompare(b.student_name))
    case 'readiness':
      // Least done first. Measured on essays, not on the opt-in requirement
      // checklist — readinessPct() reports 0 for every untracked student, which
      // would rank the whole roster as equally behind. Nothing to measure sinks.
      return out.sort((a, b) => (essayProgress(a).pct ?? 101) - (essayProgress(b).pct ?? 101))
    case 'late':
      return out.sort((a, b) => {
        const d = overdueCount(b) - overdueCount(a)
        return d !== 0 ? d : (overdueDaysLate(b) ?? 0) - (overdueDaysLate(a) ?? 0)
      })
    case 'deadline':
      // Students with no deadline set sink; they are not urgent, just idle.
      return out.sort((a, b) => {
        if (!a.next_deadline) return 1
        if (!b.next_deadline) return -1
        return a.next_deadline.localeCompare(b.next_deadline)
      })
    case 'risk':
      return out.sort((a, b) => {
        const d = RISK_RANK[triageFor(a).level] - RISK_RANK[triageFor(b).level]
        if (d !== 0) return d
        const late = overdueCount(b) - overdueCount(a)
        return late !== 0 ? late : (essayProgress(a).pct ?? 101) - (essayProgress(b).pct ?? 101)
      })
    case 'activity':
      return out.sort((a, b) => (daysSince(studentLastSeenAt(b)) ?? 1e9) - (daysSince(studentLastSeenAt(a)) ?? 1e9))
    case 'waiting':
      return out.sort((a, b) => toReadCount(b) - toReadCount(a))
  }
}

export function matchesQuery(r: CaseloadRow, q: string): boolean {
  const s = q.trim().toLowerCase()
  if (!s) return true
  return (
    r.student_name.toLowerCase().includes(s) ||
    r.workspace_name.toLowerCase().includes(s) ||
    (r.student_email ?? '').toLowerCase().includes(s) ||
    String(r.grad_year ?? '').includes(s)
  )
}

/* ---------- caseload-wide totals for the KPI row ---------- */

export interface CaseloadTotals {
  students: number
  awaitingFeedback: number
  askedOfMe: number
  /** Overdue ITEMS across the caseload, not students. */
  overdue: number
  /** Students carrying at least one overdue item. */
  lateStudents: number
  /** Students whose triage level is `urgent`. */
  attention: number
  quiet: number
  dueThisWeek: number
}

export function totalsFor(rows: CaseloadRow[]): CaseloadTotals {
  let awaitingFeedback = 0
  let askedOfMe = 0
  let overdue = 0
  let lateStudents = 0
  let attention = 0
  let quiet = 0
  let dueThisWeek = 0
  for (const r of rows) {
    awaitingFeedback += r.drafts_awaiting
    askedOfMe += r.my_pending_requests
    const late = overdueCount(r)
    overdue += late
    if (late > 0) lateStudents++
    if (triageFor(r).level === 'urgent') attention++
    const q = daysSince(studentLastSeenAt(r))
    if (q !== null && q >= QUIET_DAYS) quiet++
    const d = daysUntil(r.next_deadline)
    if (d !== null && d >= 0 && d <= 7) dueThisWeek++
  }
  return {
    students: rows.length,
    awaitingFeedback,
    askedOfMe,
    overdue,
    lateStudents,
    attention,
    quiet,
    dueThisWeek,
  }
}

/* ---------- roster filters ---------- */

/** The filter vocabulary shared by the counselor dashboard's figures rail and
    /app/students' filter chips. One definition so a figure that reads 3 and a
    filtered list that shows 4 can never happen. */
export type CaseloadFilter = 'all' | 'attention' | 'waiting' | 'late' | 'week' | 'quiet'

export function filterCaseload(rows: CaseloadRow[], key: CaseloadFilter): CaseloadRow[] {
  switch (key) {
    case 'all':
      return rows
    case 'attention':
      return rows.filter((r) => triageFor(r).level === 'urgent')
    case 'waiting':
      return rows.filter((r) => toReadCount(r) > 0)
    case 'late':
      return rows.filter((r) => overdueCount(r) > 0)
    case 'week':
      return rows.filter((r) => {
        const d = daysUntil(r.next_deadline)
        return d !== null && d >= 0 && d <= 7
      })
    case 'quiet':
      return rows.filter((r) => {
        const q = daysSince(studentLastSeenAt(r))
        return q !== null && q >= QUIET_DAYS
      })
  }
}
