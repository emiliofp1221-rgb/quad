import { useId, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { MessageSquare, UserPlus, Users } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import { AddStudentDialog } from '../billing/AddStudentDialog'
import {
  triageFor,
  sortCaseload,
  filterCaseload,
  totalsFor,
  daysUntil,
  daysSince,
  overdueCount,
  overdueDaysLate,
  nextDeadlineEmpty,
  nextBeyondHorizon,
  HORIZON_DAYS,
  type CaseloadFilter,
  type RiskLevel,
  type SortKey,
} from '../../lib/caseload'
import { composeCounselorBrief, firstNameOf } from '../../lib/brief'
import { pastDueAgeLabel, studentChatPath, studentLastSeenAt, studentPlannerPath, taskHolders, toReadCount, unreadStudents, withToRead } from '../../lib/caseload-signals'
import { lastSeenText } from '../../lib/roster-copy'
import { CHAT_COPY, messageName } from '../../lib/chat-copy'
import { COUNSELOR_PLANNER_ROW, HORIZON_AFTER, ROSTER_NEXT_DEADLINE, lowerFirst, plural, todayKey } from '../../lib/brief-copy'
import { cls, fmtDate, fmtDayDate } from '../../lib/utils'
import { EmptyState, Spinner } from '../../components/ui'
import { BriefIndex, Dateline, Prose, lastFlourishOn } from './BriefParts'
import { EssayMeter, LateCell, QueueItem, StudentCell, useCaseload, useReviewQueue, useStudentUnread } from './parts'

/* THE COUNSELOR'S LEDGER (v0.28.0)

   An in-between, deliberately. v0.27.0 made every dashboard a Morning Brief:
   a headline, a deck, and at most three items — one per lane. That cap is the
   whole point for a student with one application to write, and it is the wrong
   instrument for an adult carrying thirty: the lanes name ONE student, ONE
   queue and ONE silence, and the other twenty-nine live below the fold or not
   at all. Emilio's read: "with a smaller workload it could make a counselor
   miss things."

   So the register stays and the cap goes. Kept from the brief: the dateline,
   the headline that PICKS someone to start with, the deck, and the three lanes
   — compressed from three screens of prose into one three-column band. Brought
   back from the pre-brief caseload page: figures, and a real table.

   Two things earn their place beyond a straight revert:

   1. The figures rail is not a KPI row, it is the roster's filter. The old
      dashboard's comment claimed the KPIs were "a set of filters onto the
      roster" and they never were — they were five numbers, two of which
      restated the section below them. Here, clicking one narrows the table.

   2. Triage no longer runs on requirements. `readinessPct()` and riskFor()'s
      "open work" both derive from `reqs_done`/`reqs_total`, which was sound
      while every school was auto-stamped with a checklist; requirements are
      opt-in as of 2026-07-29, so that arithmetic now reports 0% for everyone
      and "On track" for a student with nothing drafted and a deadline
      tomorrow. This page reads essays, deadlines, silence and what is actually
      past due — see triageFor()/essayProgress() in lib/caseload.ts. */

interface Col {
  label: string
  /** Absent for a column with nothing sensible to order by. */
  sort?: SortKey
  /** What the sort actually does, for aria-sort and the header arrow. */
  dir?: 'ascending' | 'descending'
}

const COLS: Col[] = [
  { label: 'Student', sort: 'name', dir: 'ascending' },
  { label: 'Status', sort: 'risk', dir: 'descending' },
  { label: 'Essays done', sort: 'readiness', dir: 'ascending' },
  { label: 'Schools in' },
  { label: 'To read', sort: 'waiting', dir: 'descending' },
  { label: 'Past due', sort: 'late', dir: 'descending' },
  { label: 'Next deadline', sort: 'deadline', dir: 'ascending' },
  { label: 'Last seen', sort: 'activity', dir: 'descending' },
]

/** "1 student" / "27 students" — digits. brief-copy's `plural()` SPELLS the
    number ("twenty-seven students"), which is right for the brief's sentences
    and wrong for a mono-caps column head on a data table. Its own comment says
    so: spelling is for a sentence, not an instrument. */
const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`

/** Status as a word rather than a meter — a percentage buys a professional
    nothing, and "needs you" is the sentence they were going to say anyway. */
function statusOf(level: RiskLevel): [string, string] {
  if (level === 'urgent') return ['needs you', 'st-need']
  if (level === 'watch') return ['watch', 'st-watch']
  return ['moving', 'st-move']
}

/* The student's own last action (#101), in the same words as /app/students. */
function LastSeen({ ts }: { ts: string | null }) {
  const d = daysSince(ts)
  if (d === null) return <span className="u-xs u-faint">{lastSeenText(d)}</span>
  return <span className={cls('meta', d >= 14 && 'is-stale')}>{lastSeenText(d)}</span>
}

export default function CounselorDashboard() {
  const { profile, session } = useWorkspace()
  const { rows, loading, error } = useCaseload()
  const { rows: queue } = useReviewQueue()
  const { counts: unreadCounts, loading: unreadLoading, failed: unreadFailed } = useStudentUnread()
  const unreadHeadId = useId()
  const unread = useMemo(() => unreadStudents(rows, unreadCounts), [rows, unreadCounts])
  const nav = useNavigate()
  const [sort, setSort] = useState<SortKey>('risk')
  const [filter, setFilter] = useState<CaseloadFilter>('all')
  const [showAdd, setShowAdd] = useState(false)

  const totals = useMemo(() => totalsFor(rows), [rows])
  const shown = useMemo(
    // #169: the roster's to-read cell, filter and sort count the same queue
    // "Waiting on you" and the "Essays to read" figure show.
    () => sortCaseload(filterCaseload(withToRead(rows, queue), filter), sort),
    [rows, queue, filter, sort],
  )
  const uid = session?.user.id ?? 'anon'

  const brief = useMemo(
    () =>
      composeCounselorBrief({
        counselorFirstName: firstNameOf(profile?.name ?? 'there'),
        rows,
        queueLength: queue.length,
        // The same array "Waiting on you" renders below, so the brief's
        // "Read in order" opens that list's first row (#75).
        firstInQueue: queue[0] ?? null,
        userId: uid,
        now: new Date(),
        lastFlourishOn: lastFlourishOn(uid),
      }),
    [profile?.name, rows, queue, uid],
  )

  // Everything due in the next fortnight — the horizon a counselor plans
  // against. next_deadline is RPC-filtered to today or later, so this is
  // strictly forward-looking; lateness is the band above, not here.
  const horizon = useMemo(
    () =>
      rows
        .map((r) => ({ row: r, d: daysUntil(r.next_deadline) }))
        .filter((x) => x.d !== null && x.d >= 0 && x.d <= HORIZON_DAYS)
        .sort((a, b) => (a.d ?? 0) - (b.d ?? 0)),
    [rows],
  )

  // The one nearest deadline beyond that fortnight, shown under the list
  // whether the list is empty or not (#79): a full December list must not hide
  // a Jan 1 date. Same rows, so no new query.
  const after = useMemo(() => nextBeyondHorizon(rows), [rows])

  // What is actually past due, oldest first. The one thing the brief could not
  // say at all: it had no lane for it and no column to read it from.
  const late = useMemo(
    () =>
      rows
        .filter((r) => overdueCount(r) > 0)
        .sort((a, b) => (overdueDaysLate(b) ?? 0) - (overdueDaysLate(a) ?? 0)),
    [rows],
  )

  const figures: Array<{
    key: CaseloadFilter
    label: string
    value: number
    tone?: 'urgent' | 'warn' | 'good'
  }> = [
    { key: 'all', label: 'Students', value: totals.students },
    {
      key: 'attention',
      label: 'Need you',
      value: totals.attention,
      tone: totals.attention ? 'urgent' : 'good',
    },
    {
      key: 'waiting',
      label: 'Essays to read',
      value: queue.length,
      tone: totals.askedOfMe ? 'urgent' : undefined,
    },
    {
      key: 'late',
      label: 'Past due',
      value: totals.overdue,
      tone: totals.overdue ? 'urgent' : 'good',
    },
    {
      key: 'week',
      label: 'Due this week',
      value: totals.dueThisWeek,
      tone: totals.dueThisWeek ? 'warn' : undefined,
    },
    {
      key: 'quiet',
      label: 'Gone quiet',
      value: totals.quiet,
      tone: totals.quiet ? 'warn' : 'good',
    },
  ]

  // Tasks on me count across the caseload, but the Planner shows one student,
  // so the row opens the student holding the most and names the holders (#152).
  const holders = useMemo(() => taskHolders(rows), [rows])
  const tasksOnMe = holders.reduce((n, h) => n + h.n, 0)

  // The brief allows itself exactly one clay action; it stays the page's, and
  // the lane that owns it drops its own link rather than saying it twice.
  const spotlight = brief.items.find((i) => i.action?.spotlight)?.action

  // Wait for the unread counts too, so the section never pops in above the
  // lanes after Today has drawn (#129).
  if (loading || unreadLoading) return <Spinner label="Loading your students…" />
  if (error) return <p className="u-sm req-overdue" style={{ padding: 24 }}>{error}</p>

  if (rows.length === 0) {
    return (
      <div className="psheet page rise-in">
        <EmptyState
          icon={<Users />}
          title="No students yet"
          action={
            <div className="u-row" style={{ gap: 8 }}>
              <button className="btn btn-accent" onClick={() => setShowAdd(true)}>
                <UserPlus /> Invite a student
              </button>
              <Link to="/app/people" className="btn btn-secondary">See who's here</Link>
            </div>
          }
        >
          Invite a student with a link — they create their account and their
          workspace joins your plan on <strong>Quad Plus</strong>. A student who
          invites you to their own application shows up here too.
        </EmptyState>
        {showAdd && <AddStudentDialog onClose={() => setShowAdd(false)} />}
      </div>
    )
  }

  return (
    <div className="cboard page rise-in">
      <Dateline brief={brief} />
      <h1 className="brief-headline page-title">{brief.headline}</h1>
      <p className="brief-deck">{brief.deck}</p>

      <div className="cboard-act">
        {spotlight?.to && (
          <Link className="btn btn-accent" to={spotlight.to}>{spotlight.label}</Link>
        )}
        <button className="btn btn-secondary" onClick={() => setShowAdd(true)}>
          <UserPlus /> Invite a student
        </button>
        <Link className="golink" to="/app/students">Search and filter the roster</Link>
      </div>

      {/* Students who wrote to you (#129): only when someone did, or when we
          couldn't check (a missing section would say nobody wrote). */}
      {(unread.length > 0 || unreadFailed) && (
        <section className="unread-sec" aria-labelledby={unreadHeadId}>
          <h2 id={unreadHeadId} className="section-title rule-head-h">
            <span>{CHAT_COPY.unreadHeading}</span>
            {!unreadFailed && <span>{CHAT_COPY.unreadStudents(unread.length)}</span>}
          </h2>
          {unreadFailed ? (
            <p className="brief-empty">{CHAT_COPY.unreadFailed}</p>
          ) : (
            <div className="rows">
              {unread.map((u) => (
                <Link key={u.workspace_id} to={studentChatPath(u.workspace_id)} className="row hoverable unread-row">
                  <span className="row-wrap">
                    <strong>{messageName(u.student_name)}</strong> {CHAT_COPY.unreadRow(u.unread)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {/* The three lanes, still one per lane — a band, not three screens. */}
      <div className="clanes">
        {brief.items.map((item) => (
          <section key={item.lane} className={cls('clane', item.done && 'is-done')}>
            <div className="eyebrow">{item.eyebrow}</div>
            <Prose body={item.body} />
            {item.action?.to && !item.action.spotlight && (
              <Link className="golink" to={item.action.to}>{item.action.label}</Link>
            )}
            {item.alt?.to && (
              <Link className="golink" to={item.alt.to}>{item.alt.label}</Link>
            )}
          </section>
        ))}
      </div>

      {/* Figures that do something: each one narrows the table below. */}
      <div className="cfigs" role="group" aria-label="Narrow the roster">
        {figures.map((f) => (
          <button
            key={f.key}
            className={cls('cfig', f.tone && `cfig-${f.tone}`)}
            aria-pressed={filter === f.key}
            onClick={() => setFilter(filter === f.key ? 'all' : f.key)}
          >
            <span className="n">{f.value}</span>
            <span className="l">{f.label}</span>
          </button>
        ))}
      </div>

      {late.length > 0 && (
        <section className="sec tight">
          <div className="rule-head">
            <span>Past due — {count(totals.overdue, 'item')} across {count(late.length, 'student')}</span>
          </div>
          <div className="rows">
            {late.slice(0, 8).map((r) => {
              const n = overdueCount(r)
              const age = overdueDaysLate(r)
              return (
                <div key={r.workspace_id} className="row-line armed">
                  <Link
                    to={`/app/students/${r.workspace_id}`}
                    className="row hoverable"
                    style={{ gridTemplateColumns: 'minmax(0,180px) minmax(0,1fr) minmax(0,120px)' }}
                  >
                    <strong>{r.student_name}</strong>
                    <span className="u-truncate">
                      {r.overdue_title ?? count(n, 'item')} past its date
                      {n > 1 && <span className="rsub">+{n - 1} more</span>}
                    </span>
                    <span className="meta req-overdue" style={{ textAlign: 'right' }}>
                      {/* The title names one item, the age is the OLDEST
                          slip: with 2+ items it says "oldest" (#187). No age
                          before migration 000048 reads "past due". */}
                      {pastDueAgeLabel(n, age)}
                    </span>
                  </Link>
                  <MessageLink wsId={r.workspace_id} name={r.student_name} />
                </div>
              )
            })}
          </div>
          {late.length > 8 && (
            <p className="quiet" style={{ marginTop: 10 }}>
              and {count(late.length - 8, 'more student')}
            </p>
          )}
        </section>
      )}

      {/* The roster. Every student, eight facts each, no truncation — the thing
          the lane cap was hiding. */}
      <section className="sec">
        <div className="rule-head">
          <span>
            The roster
            {filter === 'all'
              ? ` — ${count(rows.length, 'student')}`
              : ` — ${shown.length} of ${rows.length}`}
          </span>
          {filter !== 'all' && (
            <button className="linkish" onClick={() => setFilter('all')}>Show everyone</button>
          )}
        </div>
        <div className="table-scroll">
          <table className="table ledger">
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th
                    key={c.label}
                    aria-sort={c.sort && sort === c.sort ? c.dir : undefined}
                    className={cls(c.dir && (c.dir === 'ascending' ? 'is-asc' : 'is-desc'))}
                  >
                    {c.sort ? (
                      <button onClick={() => setSort(c.sort as SortKey)}>{c.label}</button>
                    ) : (
                      c.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const triage = triageFor(r)
                const [word, tone] = statusOf(triage.level)
                const waiting = toReadCount(r)
                const to = `/app/students/${r.workspace_id}`
                return (
                  <tr key={r.workspace_id} onClick={() => nav(to)}>
                    <td>
                      <span className="roster-who-line">
                        <StudentCell row={r} />
                        <MessageLink wsId={r.workspace_id} name={r.student_name} inTable unread={unreadCounts.get(r.workspace_id) ?? 0} />
                      </span>
                    </td>
                    <td>
                      <span className="lstat">
                        <strong className={cls('rstat', tone)}>{word}</strong>
                        <span className="u-xs u-faint u-truncate">
                          {triage.reasons[0] ?? 'nothing overdue'}
                        </span>
                      </span>
                    </td>
                    <td><EssayMeter row={r} /></td>
                    <td className="u-tabular u-xs">
                      {r.schools_total ? `${r.schools_submitted}/${r.schools_total}` : '—'}
                    </td>
                    <td>
                      {waiting > 0 ? (
                        <span className="chip chip-sky">{waiting}</span>
                      ) : (
                        <span className="u-xs u-faint">—</span>
                      )}
                    </td>
                    <td><LateCell row={r} /></td>
                    <td>
                      {r.next_deadline ? (
                        <span className="lnext">
                          <span
                            className={cls(
                              'meta',
                              (daysUntil(r.next_deadline) ?? 99) <= 7 && 'warn',
                            )}
                          >
                            {fmtDate(r.next_deadline, false)}
                          </span>
                          <span className="u-xs u-faint u-truncate">{r.next_deadline_title}</span>
                        </span>
                      ) : (
                        <span className="u-xs u-faint">
                          {lowerFirst(ROSTER_NEXT_DEADLINE[nextDeadlineEmpty(r) ?? 'noDate'])}
                        </span>
                      )}
                    </td>
                    <td><LastSeen ts={studentLastSeenAt(r)} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {shown.length === 0 && (
          <p className="brief-empty">
            No student matches that. <button className="linkish" onClick={() => setFilter('all')}>
              Show everyone
            </button>
          </p>
        )}
      </section>

      <div className="cduo">
        <section>
          <div className="rule-head">
            <span>Waiting on you — {queue.length === 0 ? 'clear' : count(queue.length, 'essay')}</span>
            {queue.length > 8 && <span className="quiet">first 8</span>}
          </div>
          {queue.length === 0 ? (
            <p className="brief-empty">
              Nothing to read right now. When a student asks you for feedback or moves a draft
              to “awaiting feedback”, it lands here.
            </p>
          ) : (
            <div className="queue-list">
              {queue.slice(0, 8).map((q) => (
                <div key={q.essay_id} className="row-line armed">
                  <QueueItem row={q} />
                  <MessageLink wsId={q.workspace_id} name={q.student_name} />
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <div className="rule-head">
            <span>Next fourteen days</span>
          </div>
          {horizon.length === 0 && <p className="brief-empty">No deadlines in the next two weeks.</p>}
          {(horizon.length > 0 || after) && (
            <div className="rows plain">
              {horizon.map(({ row, d }) => (
                <div key={row.workspace_id} className="row-line armed">
                  <Link
                    to={`/app/students/${row.workspace_id}`}
                    className="row hoverable"
                    style={{ gridTemplateColumns: '56px minmax(0,1fr)' }}
                  >
                    <span className="meta strong">{d === 0 ? 'today' : `${d}d`}</span>
                    <span className="u-truncate">
                      {row.next_deadline_title}
                      <span className="rsub">{row.student_name}</span>
                    </span>
                  </Link>
                  <MessageLink wsId={row.workspace_id} name={row.student_name} />
                </div>
              ))}
              {after && (
                // The nearest deadline beyond the fourteen days (#79). It wraps
                // instead of truncating: the student's name must stay visible.
                <div className="row-line armed">
                  <Link
                    to={`/app/students/${after.row.workspace_id}`}
                    className="row hoverable"
                    style={{ gridTemplateColumns: '56px minmax(0,1fr)' }}
                  >
                    <span className="meta strong" aria-hidden="true">
                      {HORIZON_AFTER.days(after.d)}
                    </span>
                    <span className="row-wrap">
                      <span className="meta strong row-lead">
                        {HORIZON_AFTER.lead(fmtDayDate(after.row.next_deadline!))}
                      </span>
                      {after.row.next_deadline_title}
                      <span className="rsub">{after.row.student_name}</span>
                      <span className="visually-hidden">{HORIZON_AFTER.daysSr(after.d)}</span>
                    </span>
                  </Link>
                  <MessageLink wsId={after.row.workspace_id} name={after.row.student_name} />
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <BriefIndex
        title="The rest of the office"
        rows={[
          { mod: 'Students', fact: plural(rows.length, 'on the roster', 'on the roster'), to: '/app/students' },
          { mod: 'Messages', fact: 'talk to a student or a parent', to: '/app/chat' },
          {
            mod: 'Planner',
            fact: holders.length
              ? COUNSELOR_PLANNER_ROW.fact(tasksOnMe, holders.map((h) => firstNameOf(h.row.student_name)))
              : COUNSELOR_PLANNER_ROW.none,
            to: holders.length ? studentPlannerPath(holders[0].row.workspace_id) : '/app/planner',
          },
        ]}
      />

      <p className="brief-foot">
        QUAD v{__APP_VERSION__} · COUNSELOR’S EDITION · {todayKey().toUpperCase()}
      </p>

      {showAdd && <AddStudentDialog onClose={() => setShowAdd(false)} />}
    </div>
  )
}

/* "Message {Name}" beside a row that names one student (#91). A sibling of the
   row's link, never inside it. In the roster the <tr> navigates on click, so
   the link stops the click there or the student page would open instead. */
function MessageLink({ wsId, name, inTable, unread = 0 }: { wsId: string; name: string | null; inTable?: boolean; unread?: number }) {
  // The roster's link carries the student's unread count (#129): visible, and
  // in the name. The number is aria-hidden because the label already says it.
  const label = unread > 0 ? CHAT_COPY.messageUnread(name, unread) : CHAT_COPY.message(name)
  return (
    <Link
      className={cls('btn-icon', !inTable && 'row-act', unread > 0 && 'has-count')}
      to={studentChatPath(wsId)}
      aria-label={label}
      data-tip={label}
      onClick={inTable ? (e) => e.stopPropagation() : undefined}
    >
      <MessageSquare aria-hidden />
      {unread > 0 && <span className="msg-count" aria-hidden="true">{unread}</span>}
    </Link>
  )
}
