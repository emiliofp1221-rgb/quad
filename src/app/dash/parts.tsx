/* Shared vocabulary for the caseload dashboards.

   The three adult dashboards answer different questions — breadth (counselor),
   depth (parent), queue (teacher) — but they draw on the same handful of
   primitives. Keeping them here is what stops the three from drifting into
   three dialects of the same idea. */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CircleCheck, Clock } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import {
  fetchCaseload,
  fetchReviewQueue,
  fetchStudentUnread,
  readinessPct,
  tracksRequirements,
  essayProgress,
  overdueCount,
  overdueDaysLate,
  nextDeadlineEmpty,
  triageFor,
  daysUntil,
  daysSince,
  studentLastSeenAt,
  type CaseloadRow,
  queueItemPath,
  type ReviewQueueRow,
  type RiskLevel,
} from '../../lib/caseload'
import { ROSTER_NEXT_DEADLINE } from '../../lib/brief-copy'
import { lastSeenText } from '../../lib/roster-copy'
import { cls, fmtDate } from '../../lib/utils'
import { Avatar } from '../../components/ui'

/* ---------- data ---------- */

/** Caseload rows, refetched when anything in ANY supported workspace changes.
    `versions.roster` is bumped by the schema-wide subscription for every
    workspace in the membership set, not just the active one. */
export function useCaseload() {
  const { versions, membershipsReady } = useWorkspace()
  const [rows, setRows] = useState<CaseloadRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setRows(await fetchCaseload())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your students.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (membershipsReady) load()
  }, [load, membershipsReady, versions.roster])

  return { rows, loading, error, reload: load }
}

/** Each advised student's unread messages to the caller (#129): ONE call for
    every workspace, fetched on mount (Today remounts on every navigation, so
    coming back from Messages refreshes it) and when the roster changes. No
    realtime. `failed` is kept apart from "none", so Today never says nobody
    wrote when it couldn't check. */
export function useStudentUnread() {
  const { versions, membershipsReady } = useWorkspace()
  const [counts, setCounts] = useState<Map<string, number>>(() => new Map())
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setCounts(await fetchStudentUnread())
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (membershipsReady) load()
  }, [load, membershipsReady, versions.roster])

  return { counts, loading, failed }
}

export function useReviewQueue() {
  const { versions, membershipsReady } = useWorkspace()
  const [rows, setRows] = useState<ReviewQueueRow[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      setRows(await fetchReviewQueue())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (membershipsReady) load()
  }, [load, membershipsReady, versions.roster])

  return { rows, loading, reload: load }
}

/* ---------- pieces ---------- */

export function Kpi({
  value,
  label,
  tone = 'plain',
  to,
}: {
  value: number | string
  label: string
  tone?: 'plain' | 'urgent' | 'warn' | 'good'
  to?: string
}) {
  const body = (
    <>
      <strong className="u-tabular">{value}</strong>
      <span>{label}</span>
    </>
  )
  return to ? (
    <Link to={to} className={cls('kpi', `kpi-${tone}`, 'kpi-link')}>
      {body}
    </Link>
  ) : (
    <div className={cls('kpi', `kpi-${tone}`)}>{body}</div>
  )
}

export function RiskChip({ level, label }: { level: RiskLevel; label: string }) {
  if (level === 'none') {
    return (
      <span className="chip chip-safety">
        <CircleCheck /> On track
      </span>
    )
  }
  return (
    <span className={cls('chip', level === 'urgent' ? 'chip-danger' : 'chip-outline')}>
      {level === 'urgent' ? <AlertTriangle /> : <Clock />}
      {label}
    </span>
  )
}

/** A due date with its urgency made legible at a glance. With no upcoming
    date it says whether nothing was ever dated or everything has passed (#77). */
export function DeadlineCell({ row }: { row: CaseloadRow }) {
  const empty = nextDeadlineEmpty(row)
  const date = row.next_deadline
  const title = row.next_deadline_title
  if (empty || !date) {
    return <span className="u-faint u-xs">{ROSTER_NEXT_DEADLINE[empty ?? 'noDate']}</span>
  }
  const d = daysUntil(date)
  const late = d !== null && d < 0
  const soon = d !== null && d >= 0 && d <= 7
  return (
    <span className="roster-deadline" title={title ?? undefined}>
      <span className={cls('u-tabular u-xs', late && 'req-overdue', soon && 'roster-soon')}>
        {fmtDate(date, false)}
      </span>
      <span className="u-truncate u-xs u-faint">{title}</span>
    </span>
  )
}

/* The student's own last action (#101), in the same words as Today's Last seen. */
export function LastActive({ ts }: { ts: string | null }) {
  const d = daysSince(ts)
  if (d === null) return <span className="u-faint u-xs">{lastSeenText(d)}</span>
  return <span className={cls('u-xs', d >= 14 ? 'u-faint' : 'u-muted')}>{lastSeenText(d)}</span>
}

/** Name + avatar, linking into the student's detail page. */
export function StudentCell({ row }: { row: CaseloadRow }) {
  return (
    <Link to={`/app/students/${row.workspace_id}`} className="roster-who">
      <Avatar name={row.student_name} size="sm" />
      <span className="roster-who-text">
        <strong className="u-truncate">{row.student_name}</strong>
        <span className="u-xs u-faint">
          {row.grad_year ? `Class of ${row.grad_year}` : row.workspace_name}
        </span>
      </span>
    </Link>
  )
}

export function Readiness({ row }: { row: CaseloadRow }) {
  // Requirements are opt-in, so most students track none. A 0% meter reads as a
  // judgement ("this student has done nothing"); "not tracked" is the truth.
  if (!tracksRequirements(row)) return <span className="quiet">Not tracked</span>
  const pct = readinessPct(row)
  return (
    <span className="roster-ready">
      <span className="meter">
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="u-xs u-faint u-tabular">{pct}%</span>
    </span>
  )
}

/** How far along, measured on essays — the progress signal that exists without
    anyone opting into a checklist. */
export function EssayMeter({ row }: { row: CaseloadRow }) {
  const { done, total, pct } = essayProgress(row)
  if (pct === null) return <span className="quiet">No essays</span>
  return (
    <span className="roster-ready">
      <span className={cls('meter', pct === 100 && 'meter-done')}>
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="u-xs u-faint u-tabular">
        {done}/{total}
      </span>
    </span>
  )
}

/** Open commitments past their date, and how stale the worst of them is. */
export function LateCell({ row }: { row: CaseloadRow }) {
  const n = overdueCount(row)
  if (n === 0) {
    // Distinguish "nothing is late" from "nothing is tracked, so we cannot say".
    return row.overdue_total === undefined && !tracksRequirements(row) ? (
      <span className="quiet">Not tracked</span>
    ) : (
      <span className="u-xs u-faint">—</span>
    )
  }
  const age = overdueDaysLate(row)
  return (
    <span className="late-cell">
      <strong className="req-overdue u-tabular">{n} late</strong>
      {age !== null && age > 0 && <span className="u-xs u-faint u-tabular">oldest {age}d</span>}
    </span>
  )
}

/** The roster table — the counselor dashboard's centrepiece, reused in full on
    /app/students. `compact` drops the columns that only earn their space on a
    dedicated page. */
export function RosterTable({
  rows,
  compact = false,
  emptyNote,
}: {
  rows: CaseloadRow[]
  compact?: boolean
  emptyNote?: ReactNode
}) {
  if (rows.length === 0) {
    return <p className="u-sm u-muted" style={{ padding: '18px 0' }}>{emptyNote}</p>
  }
  return (
    <div className="table-scroll">
      <table className="table table-hover roster">
        <thead>
          <tr>
            <th>Student</th>
            <th>Readiness</th>
            {!compact && <th>Schools</th>}
            <th>Essays</th>
            <th>Next deadline</th>
            {!compact && <th>Last active</th>}
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const risk = triageFor(r)
            const waiting = r.drafts_awaiting + r.my_pending_requests
            return (
              <tr key={r.workspace_id}>
                <td><StudentCell row={r} /></td>
                <td><Readiness row={r} /></td>
                {!compact && (
                  <td className="u-tabular u-xs">
                    {r.schools_total ? `${r.schools_submitted}/${r.schools_total}` : '—'}
                  </td>
                )}
                <td>
                  {waiting > 0 ? (
                    <span className="chip chip-sky">{waiting} to read</span>
                  ) : (
                    <span className="u-xs u-faint u-tabular">
                      {r.essays_total ? `${r.essays_final}/${r.essays_total} final` : '—'}
                    </span>
                  )}
                </td>
                <td><DeadlineCell row={r} /></td>
                {!compact && <td><LastActive ts={studentLastSeenAt(r)} /></td>}
                <td><RiskChip level={risk.level} label={risk.label} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** One essay waiting on the signed-in adult. */
export function QueueItem({ row }: { row: ReviewQueueRow }) {
  const over = row.word_limit !== null && row.word_count > row.word_limit
  return (
    <Link
      to={queueItemPath(row)}
      className="queue-item"
    >
      <div className="queue-main">
        <div className="queue-top">
          <strong className="u-truncate">{row.title}</strong>
          {row.requested ? (
            <span className="chip chip-plum">Asked you</span>
          ) : (
            <span className="chip chip-outline">Open for feedback</span>
          )}
        </div>
        <div className="queue-meta u-xs u-faint">
          <span>{row.student_name}</span>
          {row.school_name && <span>· {row.school_name}</span>}
          {row.draft_number !== null && <span>· Version {row.draft_number}</span>}
          <span className={cls('u-tabular', over && 'req-overdue')}>
            · {row.word_count}
            {row.word_limit ? `/${row.word_limit}` : ''} words
          </span>
          {row.open_comments > 0 && <span>· {row.open_comments} open</span>}
        </div>
        {row.requested_note && <p className="queue-note u-xs">“{row.requested_note}”</p>}
      </div>
      {row.due_date && (
        <span className="queue-due u-xs u-tabular">{fmtDate(row.due_date, false)}</span>
      )}
    </Link>
  )
}

export function SectionHead({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="u-spread">
      <h2 className="card-title">{title}</h2>
      {action}
    </div>
  )
}
