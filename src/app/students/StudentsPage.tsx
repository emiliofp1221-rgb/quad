import { useMemo, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { Search, UserPlus, Users } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import {
  filterCaseload,
  matchesQuery,
  sortCaseload,
  totalsFor,
  withToRead,
  type CaseloadFilter,
  type SortKey,
} from '../../lib/caseload'
import { EmptyState, Spinner } from '../../components/ui'
import { Kpi, RosterTable, useCaseload, useReviewQueue } from '../dash/parts'
import { AddStudentDialog } from '../billing/AddStudentDialog'

/* The full roster. The dashboard shows the top eight; this is everything, with
   search and filters, for a counselor whose caseload outgrew a glance.

   The workspace switcher in the sidebar was the only cross-student surface
   before this — a flat, unsearchable menu that stopped scaling past a handful. */

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'risk', label: 'Needs attention' },
  { key: 'name', label: 'Name' },
  { key: 'deadline', label: 'Next deadline' },
  { key: 'readiness', label: 'Least ready' },
  { key: 'waiting', label: 'Waiting on me' },
  { key: 'activity', label: 'Quietest' },
]

export default function StudentsPage() {
  const { hasCaseload, membershipsReady, memberships } = useWorkspace()
  const { rows, loading, error } = useCaseload()
  const { rows: queue } = useReviewQueue()
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<SortKey>('risk')
  const [filter, setFilter] = useState<CaseloadFilter>('all')
  const [adding, setAdding] = useState(false)

  const totals = useMemo(() => totalsFor(rows), [rows])

  /* The route already guards this (RequireCaseload in App.tsx); repeating it
     here is the second of the four layers the audit found empty. A component
     that can be rendered from a route is a component that WILL be rendered
     from some other route eventually. */
  const isAdvisor = memberships.some((m) => m.role === 'advisor')

  if (!membershipsReady) return <Spinner label="Loading your students…" />
  if (!hasCaseload) return <Navigate to="/app" replace />

  // Filtering is `filterCaseload` from lib/caseload, the same definition the
  // counselor dashboard's figures rail drives — these chips used to re-implement
  // it inline, which is how "needs attention" here and there drift apart.
  const shown = useMemo(
    // #169: ESSAYS, "Waiting on me" and the sort count review_queue rows,
    // the same number as the "Essays to read" figure above.
    () => sortCaseload(filterCaseload(withToRead(rows.filter((r) => matchesQuery(r, q)), queue), filter), sort),
    [rows, queue, q, sort, filter],
  )

  if (loading) return <Spinner label="Loading your students…" />
  if (error) return <p className="u-sm req-overdue" style={{ padding: 24 }}>{error}</p>

  if (rows.length === 0) {
    return (
      <div className="psheet wide page rise-in">
        <EmptyState icon={<Users />} title="No students yet">
          {isAdvisor
            ? 'Add a student to bring them onto your plan, or wait for one to invite you.'
            : 'Nobody has shared their application with you yet.'}
          {/* Adding a student spends a seat and, once billing is live, real
              money. Only a counselor is offered it. */}
          {isAdvisor && (
            <div className="u-row" style={{ marginTop: 14, justifyContent: 'center' }}>
              <button className="btn btn-primary" onClick={() => setAdding(true)}>
                <UserPlus size={15} aria-hidden /> Add a student
              </button>
            </div>
          )}
        </EmptyState>
        {adding && <AddStudentDialog onClose={() => setAdding(false)} />}
      </div>
    )
  }

  return (
    <div className="psheet wide page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="ph-sub">
            {shown.length === rows.length
              ? `${rows.length} student${rows.length === 1 ? '' : 's'}`
              : `${shown.length} of ${rows.length}`}
          </p>
        </div>
        {isAdvisor && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <UserPlus size={15} aria-hidden /> Add a student
          </button>
        )}
      </div>
      {adding && <AddStudentDialog onClose={() => setAdding(false)} />}

      <div className="kpi-row">
        <Kpi value={totals.students} label="Students" />
        {/* Queue length, so this agrees with the dashboard — see CounselorDashboard. */}
        <Kpi value={queue.length} label="Essays to read" />
        <Kpi value={totals.overdue} label="Overdue items" tone={totals.overdue ? 'urgent' : 'good'} />
        <Kpi value={totals.dueThisWeek} label="Due this week" tone={totals.dueThisWeek ? 'warn' : 'plain'} />
      </div>

      <div className="roster-controls">
        <div className="roster-search">
          <Search />
          <input
            className="input"
            placeholder="Search students…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search students"
          />
        </div>
        <div className="seg" role="group" aria-label="Filter students">
          {(
            [
              ['all', 'All'],
              ['attention', 'Needs attention'],
              ['waiting', 'Waiting on me'],
              ['late', 'Past due'],
              ['quiet', 'Gone quiet'],
            ] as Array<[CaseloadFilter, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              className={filter === k ? 'active' : ''}
              onClick={() => setFilter(k)}
              aria-pressed={filter === k}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          className="select"
          style={{ width: 'auto' }}
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="Sort students"
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>
      </div>

      <section className="card card-pad">
        <RosterTable
          rows={shown}
          emptyNote="No students match that. Try a different filter."
        />
      </section>
    </div>
  )
}
