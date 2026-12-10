import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Inbox, PenLine } from 'lucide-react'
import { useWorkspace } from '../../lib/workspace-context'
import { EmptyState, Spinner } from '../../components/ui'
import { Kpi, QueueItem, SectionHead, useCaseload, useReviewQueue } from './parts'

/* A queue, not a dashboard.

   A teacher is invited for exactly one reason: read this and tell me what you
   think. Everything else in the product — school lists, aid, decisions — is
   noise they were never given access to anyway. So the review queue isn't a
   card on this page, it IS this page, split by whether someone asked them
   personally or the student opened a draft to anyone who can comment.

   This page is also why migration 000013 widened `viewer` to `comment` on
   essays: without it a teacher could open the queue and do nothing about it. */

export default function TeacherDashboard() {
  const { profile } = useWorkspace()
  const { rows: students, loading: loadingStudents } = useCaseload()
  const { rows: queue, loading } = useReviewQueue()

  const asked = useMemo(() => queue.filter((q) => q.requested), [queue])
  const open = useMemo(() => queue.filter((q) => !q.requested), [queue])

  if (loading || loadingStudents) return <Spinner label="Loading your queue…" />

  const first = profile?.name.split(' ')[0] ?? 'there'

  return (
    <div className="psheet page rise-in">
      <div className="ph">
        <div>
          <h1 className="page-title">To read</h1>
          <p className="ph-sub">
            {queue.length === 0
              ? `Your queue is clear, ${first}.`
              : `${queue.length} essay${queue.length === 1 ? '' : 's'} across ${
                  students.length
                } student${students.length === 1 ? '' : 's'}`}
          </p>
        </div>
      </div>

      {queue.length > 0 && (
        <div className="kpi-row">
          <Kpi value={asked.length} label="Asked of you" tone={asked.length ? 'urgent' : 'plain'} />
          <Kpi value={open.length} label="Open for feedback" />
          <Kpi value={students.length} label="Students" to="/app/students" />
        </div>
      )}

      {queue.length === 0 ? (
        <EmptyState
          icon={<Inbox />}
          title="Nothing waiting on you"
          action={
            students.length > 0 ? (
              <Link to="/app/students" className="btn btn-secondary">
                See your students
              </Link>
            ) : undefined
          }
        >
          {students.length === 0
            ? 'When a student invites you to read an essay, it will show up here.'
            : 'When a student asks you for feedback, or moves a draft to “awaiting feedback”, it lands here.'}
        </EmptyState>
      ) : (
        <div className="u-stack">
          {asked.length > 0 && (
            <section className="card card-pad">
              <SectionHead title="Asked of you" />
              <p className="u-xs u-faint" style={{ marginTop: 2 }}>
                A student named you directly.
              </p>
              <div className="queue-list">
                {asked.map((q) => (
                  <QueueItem key={q.essay_id} row={q} />
                ))}
              </div>
            </section>
          )}

          {open.length > 0 && (
            <section className="card card-pad">
              <SectionHead title="Open for feedback" />
              <p className="u-xs u-faint" style={{ marginTop: 2 }}>
                Drafts anyone on the team can weigh in on.
              </p>
              <div className="queue-list">
                {open.map((q) => (
                  <QueueItem key={q.essay_id} row={q} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {students.length > 0 && (
        <section className="card card-pad" style={{ marginTop: 16 }}>
          <SectionHead title="Your students" />
          <div className="teacher-students">
            {students.map((s) => (
              <Link
                key={s.workspace_id}
                to={`/app/students/${s.workspace_id}`}
                className="teacher-student"
              >
                <strong className="u-truncate">{s.student_name}</strong>
                <span className="u-xs u-faint">
                  <PenLine className="inline-icon" style={{ width: 11, height: 11, verticalAlign: '-1px' }} />{' '}
                  {s.essays_total} essay{s.essays_total === 1 ? '' : 's'}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
