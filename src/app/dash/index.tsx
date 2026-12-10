import { lazy, Suspense } from 'react'
import { useWorkspace } from '../../lib/workspace-context'
import { Spinner } from '../../components/ui'
import StudentDashboard from './StudentDashboard'

/* The dashboard is a router over the persona, not one page with role branches.

   Every role used to land on the student dashboard, which asks "how is MY
   application going?" — the wrong subject, scope and verb for a supporting
   adult. Each persona now gets a page built around the question it actually
   has. The three adult dashboards are lazy: a student, the common case, never
   pays to parse them. */

const CounselorDashboard = lazy(() => import('./CounselorDashboard'))
const ParentDashboard = lazy(() => import('./ParentDashboard'))
const TeacherDashboard = lazy(() => import('./TeacherDashboard'))

export default function DashboardRouter() {
  const { me, persona } = useWorkspace()

  // `me` lands a beat after the workspace does. Guessing here would flash the
  // student dashboard at a counselor on every load.
  if (!me || !persona) return <Spinner label="Loading your dashboard…" />

  if (me.role === 'owner') return <StudentDashboard />

  // A `viewer` is a plain observer with no essay comment, so the review queue
  // would be permanently empty for them — they get the "how are they doing"
  // view instead. Only `teacher` has a queue to work through.
  const Adult =
    me.role === 'advisor'
      ? CounselorDashboard
      : me.role === 'teacher'
        ? TeacherDashboard
        : ParentDashboard

  return (
    <Suspense fallback={<Spinner label="Loading your dashboard…" />}>
      <Adult />
    </Suspense>
  )
}
