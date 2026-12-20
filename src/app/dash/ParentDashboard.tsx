import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { CircleDollarSign, Heart, ListChecks, Users } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import { readinessPct, daysUntil, type CaseloadRow } from '../../lib/caseload'
import { cls, fmtDate } from '../../lib/utils'
import { PLANNER_LINKS } from '../../lib/deadlines-shape'
import { parentTodayLine } from '../../lib/brief-copy'
import { useChatUnreadCount } from '../chat-unread'
import { Avatar, EmptyState, Spinner } from '../../components/ui'
import { SectionHead, useCaseload } from './parts'

/* Depth, not breadth. A parent has one or two students, so a roster table is
   the wrong shape — each student gets a full card.

   The deliberate omission: no "days since last activity", no risk chips, no
   quiet-student shaming. A counselor needs triage signals; handing the same
   ones to a parent turns the product into a surveillance tool and the
   dinner table into a status meeting. What a parent gets instead is their own
   to-do list — parents are the ones assigned the financial-aid work
   (AidPage.tsx already routes FAFSA tasks to `supporter`) — plus the money,
   which supporters are the only adult role permitted to see. */

function money(n: number | null): string {
  if (n === null) return '—'
  return `$${Math.round(n).toLocaleString()}`
}

function StudentCard({ row }: { row: CaseloadRow }) {
  const pct = readinessPct(row)
  const d = daysUntil(row.next_deadline)

  return (
    <section className="card card-pad parent-card">
      <div className="parent-card-head">
        <Avatar name={row.student_name} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="card-title u-truncate">{row.student_name}</h2>
          <p className="u-xs u-faint">
            {row.grad_year ? `Class of ${row.grad_year}` : row.workspace_name}
            {row.schools_total > 0 && ` · ${row.schools_total} schools`}
          </p>
        </div>
        <Link to={`/app/students/${row.workspace_id}`} className="btn btn-secondary btn-sm">
          Open
        </Link>
      </div>

      {/* Requirements are opt-in now, so most students track none. Rendering a
          0% meter and "0 of 0 to-dos done" told a parent their child had done
          nothing, which is a different claim from "nobody is keeping a checklist"
          — and the one thing a parent must not be misinformed about. When there
          is no checklist, say so and lead with what is actually true: how many
          applications are in. */}
      <div className="parent-progress">
        {row.reqs_total > 0 ? (
          <>
            <div className="u-spread">
              <span className="u-sm u-muted">Application progress</span>
              <span className="u-tabular u-sm">{pct}%</span>
            </div>
            <div className="meter" style={{ margin: '8px 0 4px' }}>
              <span style={{ width: `${pct}%` }} />
            </div>
            <p className="u-xs u-faint">
              {row.reqs_done} of {row.reqs_total} to-dos done ·{' '}
              {row.schools_submitted} of {row.schools_total} applications submitted
            </p>
          </>
        ) : (
          <>
            <div className="u-spread">
              <span className="u-sm u-muted">Applications in</span>
              <span className="u-tabular u-sm">
                {row.schools_submitted} of {row.schools_total}
              </span>
            </div>
            <p className="u-xs u-faint" style={{ marginTop: 8 }}>
              No requirement checklist is being tracked for these schools.
            </p>
          </>
        )}
      </div>

      <div className="parent-stats">
        <div>
          <strong className="u-tabular">{row.essays_final}/{row.essays_total || 0}</strong>
          <span>Essays finished</span>
        </div>
        <div>
          <strong className="u-tabular">{row.schools_submitted}</strong>
          <span>Applications in</span>
        </div>
        <div>
          <strong className={cls('u-tabular', d !== null && d <= 7 && 'req-overdue')}>
            {d === null ? '—' : d < 0 ? 'Past' : d === 0 ? 'Today' : `${d}d`}
          </strong>
          <span>To next deadline</span>
        </div>
      </div>

      {row.next_deadline && (
        <p className="u-sm u-muted parent-next">
          Next up: <strong>{row.next_deadline_title}</strong> on{' '}
          {fmtDate(row.next_deadline, false)}
        </p>
      )}
    </section>
  )
}

export default function ParentDashboard() {
  const { profile, me } = useWorkspace()
  const { rows, loading, error } = useCaseload()
  // The Messages badge's own count (#162): null until it lands.
  const unread = useChatUnreadCount()

  const myTasks = useMemo(() => rows.reduce((n, r) => n + r.tasks_assigned_to_me, 0), [rows])

  // The AVERAGE net price per school, not the sum. Adding up what every school
  // on the list would cost produces a big frightening number for a bill nobody
  // will ever receive — you attend one of them.
  const typicalCost = useMemo(() => {
    const priced = rows.filter((r) => r.net_price_total !== null && r.schools_total > 0)
    if (priced.length === 0) return null
    const total = priced.reduce((n, r) => n + (r.net_price_total ?? 0), 0)
    const schools = priced.reduce((n, r) => n + r.schools_total, 0)
    return schools ? total / schools : null
  }, [rows])

  if (loading) return <Spinner label="Loading…" />
  if (error) return <p className="u-sm req-overdue" style={{ padding: 24 }}>{error}</p>

  if (rows.length === 0) {
    return (
      <div className="psheet page rise-in">
        <EmptyState icon={<Users />} title="No student yet">
          When your student invites you to their application, you'll see their
          progress and anything they need from you right here.
        </EmptyState>
      </div>
    )
  }

  const first = profile?.name.split(' ')[0] ?? 'there'
  const one = rows.length === 1 ? rows[0] : null
  // Never "Nothing needs you" while a message is unread, or before we know.
  const line = parentTodayLine(myTasks, unread, first)

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">
            {one ? `${one.student_name.split(' ')[0]}'s application` : 'Your students'}
          </h1>
          {line && <p className="ph-sub">{line}</p>}
        </div>
      </div>

      <div className="parent-grid">
        <div className="u-stack">
          {rows.map((r) => (
            <StudentCard key={r.workspace_id} row={r} />
          ))}
        </div>

        <aside className="u-stack">
          {me?.role === 'supporter' && (
          <section className="card card-pad">
            <SectionHead title="Yours to do" />
            {myTasks === 0 ? (
              <p className="u-sm u-muted" style={{ marginTop: 10 }}>
                <ListChecks className="inline-icon" style={{ width: 13, height: 13, verticalAlign: '-2px' }} /> Nothing
                assigned to you. Financial-aid forms usually land here.
              </p>
            ) : (
              <div className="u-stack" style={{ gap: 6, marginTop: 10 }}>
                {rows
                  .filter((r) => r.tasks_assigned_to_me > 0)
                  .map((r) => (
                    <Link key={r.workspace_id} to={PLANNER_LINKS.todos} className="next-row">
                      <span className="u-truncate" style={{ flex: 1 }}>
                        {r.tasks_assigned_to_me} task
                        {r.tasks_assigned_to_me === 1 ? '' : 's'} for {r.student_name.split(' ')[0]}
                      </span>
                    </Link>
                  ))}
              </div>
            )}
          </section>
          )}

          {typicalCost !== null && (
            <section className="card card-pad">
              <SectionHead
                title="Typical cost a year"
                action={
                  <Link to="/app/aid" className="u-sm u-row" style={{ gap: 4 }}>
                    <CircleDollarSign style={{ width: 13, height: 13 }} /> Aid
                  </Link>
                }
              />
              <p className="dash-pct display u-tabular" style={{ marginTop: 8 }}>
                {money(typicalCost)}
              </p>
              <p className="u-xs u-faint">
                Average estimated net price across the schools on the list — what one
                year at a typical choice would cost. Only you and your student see this.
              </p>
            </section>
          )}

          {/* This page also serves a plain `viewer` (an observer), who can do
              none of these things — don't tell them to. */}
          {me?.role === 'supporter' && (
            <section className="card card-pad card-tint">
              <SectionHead title="How to help" />
              <ul className="help-list u-sm">
                <li>
                  <Heart /> Leave a comment on an essay — encouragement counts as feedback.
                </li>
                <li>
                  <ListChecks /> Take the financial-aid tasks off their plate.
                </li>
                <li>
                  <CircleDollarSign /> Talk about cost early, before decisions land.
                </li>
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
