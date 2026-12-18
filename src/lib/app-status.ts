import type { AppStatus } from './types'

/* An application is "in" once it has been sent: 'submitted', or 'decided'
   (a school only decides on an application it received). Same rule as the
   roster's "Schools in" numerator in caseload_summary, so the student file and
   the roster agree for every student (#118). */
export const APP_IN_STATUSES: readonly AppStatus[] = ['submitted', 'decided']

export const isApplicationIn = (status: AppStatus) => APP_IN_STATUSES.includes(status)

export const countApplicationsIn = (schools: ReadonlyArray<{ app_status: AppStatus }>) =>
  schools.filter((s) => isApplicationIn(s.app_status)).length
