/**
 * The enrollment to-dos Quad adds when a student commits (#197).
 *
 * One rule for what counts as an open one, shared by Decisions (which adds and
 * removes them) and Today (which counts them): one of these titles, on the
 * committed school, not done. They are recognised by title, so a renamed one
 * stops counting. No Supabase import, so a logic spec can load this.
 */
import type { Decision, ListSchool, Task } from './types'

export const ENROLL_TASKS = [
  'Pay the enrollment deposit',
  'Apply for housing',
  'Register for orientation',
  'Submit immunization forms',
  'Send final transcript',
]

export type EnrollmentTask = Pick<Task, 'title' | 'list_school_id' | 'status'>

/** The committed school and how many of its enrollment to-dos are open. */
export interface Enrollment {
  school: string
  open: number
}

/** The rule on a loaded task. */
export const isOpenEnrollmentTask = (t: EnrollmentTask, schoolId: string): boolean =>
  t.list_school_id === schoolId && ENROLL_TASKS.includes(t.title) && t.status !== 'done'

interface Filters {
  in(column: string, values: readonly string[]): Filters
  neq(column: string, value: string): Filters
}

/** The same title and status rule on a `tasks` query. The caller picks the
    school. Cast, because constraining Q to Supabase's builder is too deep for
    the type checker (TS2589); its filters return the builder itself. */
export function whereOpenEnrollment<Q extends object>(query: Q): Q {
  return (query as unknown as Filters).in('title', ENROLL_TASKS).neq('status', 'done') as unknown as Q
}

/** What Today says about the commitment, or null when there is nothing to say:
    no commitment, its school not loaded, or no enrollment to-do left open. */
export function enrollmentFor(
  decisions: ReadonlyArray<Pick<Decision, 'list_school_id' | 'committed'>>,
  tasks: readonly EnrollmentTask[],
  schools: ReadonlyArray<Pick<ListSchool, 'id' | 'name'>>,
): Enrollment | null {
  for (const s of schools) {
    if (!decisions.some((d) => d.committed && d.list_school_id === s.id)) continue
    const open = tasks.filter((t) => isOpenEnrollmentTask(t, s.id)).length
    if (open > 0) return { school: s.name, open }
  }
  return null
}
