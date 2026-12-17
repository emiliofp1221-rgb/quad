/**
 * Work item #75: on a counselor's Today (/app), the brief's queue action
 * "Read in order" opened /app/students, the roster, where no essay is shown.
 * It now opens the first essay in "Waiting on you" — the same row, the same
 * URL, built by the one shared queueItemPath().
 *
 * Checks the rendered link in both forms (the spotlight button when the queue
 * is the lead; the plain link when a behind student takes the spotlight), that
 * it matches the first QueueItem's href, and that clicking it navigates there.
 *
 * Backend: stubbed (pattern: school-req-actions.spec.ts). No database. Whether
 * the essay review screen then loads the real essay is the review screen's own
 * behaviour and is left to a real-backend pass.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { queueItemPath, type CaseloadRow, type ReviewQueueRow } from '../src/lib/caseload-signals'

const USER_ID = '00000000-0000-4000-8000-000000000075'
const OWNER_ID = '00000000-0000-4000-8000-000000000076'
const WS_ID = '00000000-0000-4000-8000-0000000000a5'
const EMAIL = 'read-in-order@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email' },
  user_metadata: { name: 'Quadtest Counselor' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Quadtest Counselor', email: EMAIL, role_hint: 'counselor', onboarded: true, created_at: NOW }
const membership = {
  workspace_id: WS_ID,
  user_id: USER_ID,
  role: 'advisor',
  perms: {},
  created_at: NOW,
  profile,
  workspace: { id: WS_ID, name: 'Quadtest Student', owner_id: OWNER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const caseRow = (over: Partial<CaseloadRow> = {}): CaseloadRow => ({
  workspace_id: WS_ID, workspace_name: 'Quadtest Student', grad_year: 2027, student_id: OWNER_ID,
  student_name: 'Quadtest Student', student_email: null, my_role: 'advisor',
  schools_total: 4, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 2, essays_not_started: 0, essays_drafting: 1, essays_in_review: 1,
  essays_final: 0, drafts_awaiting: 1, open_comments: 0, my_pending_requests: 1,
  tasks_assigned_to_me: 0, next_deadline: null, next_deadline_title: null,
  last_activity_at: new Date().toISOString(), net_price_total: null,
  ...over,
})

const qrow = (over: Partial<ReviewQueueRow>): ReviewQueueRow => ({
  essay_id: '00000000-0000-4000-8000-0000000000e1', workspace_id: WS_ID, workspace_name: 'Quadtest Student',
  student_name: 'Quadtest Student', title: 'Quadtest essay one', prompt: '', kind: 'personal',
  word_limit: 650, word_count: 300, school_name: null, draft_id: '00000000-0000-4000-8000-0000000000d1',
  draft_number: 1, draft_status: 'awaiting_feedback', requested: true, requested_at: NOW,
  requested_note: null, open_comments: 0, last_edited_at: NOW, due_date: null,
  ...over,
})

const QUEUE = [
  qrow({}),
  qrow({ essay_id: '00000000-0000-4000-8000-0000000000e2', title: 'Quadtest essay two', draft_id: null, requested: false }),
]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function openToday(page: Page, caseload: CaseloadRow[]) {
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, { access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const one = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, true)
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, caseload)
    if (path === '/rest/v1/rpc/review_queue') return json(route, QUEUE)
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.setViewportSize({ width: 1360, height: 900 })
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app')
  // "Waiting on you" has rendered both rows.
  await expect(page.locator('a.queue-item')).toHaveCount(QUEUE.length)
}

const readInOrder = (page: Page) => page.getByRole('link', { name: /Read in order/ })

const cases: Array<{ name: string; form: RegExp; caseload: CaseloadRow[] }> = [
  { name: 'as the spotlight (the queue is the lead)', form: /\bbtn-accent\b/, caseload: [caseRow()] },
  {
    name: 'as a plain link (a behind student has the spotlight)',
    form: /\bgolink\b/,
    caseload: [caseRow({ overdue_total: 2, overdue_oldest: '2026-01-01', overdue_title: 'Quadtest deadline' })],
  },
]

for (const c of cases) {
  test(`"Read in order" ${c.name} opens the first essay waiting`, async ({ page }) => {
    await openToday(page, c.caseload)
    const link = readInOrder(page)
    await expect(link).toHaveCount(1)
    await expect(link).toHaveClass(c.form)
    const want = queueItemPath(QUEUE[0])
    expect(want).toContain(`/essay/${QUEUE[0].essay_id}?v=${QUEUE[0].draft_id}`)
    await expect(link).toHaveAttribute('href', want)
    // The same row "Waiting on you" lists first.
    await expect(page.locator('a.queue-item').first()).toHaveAttribute('href', want)

    await link.click()
    await page.waitForURL((u) => u.pathname + u.search === want)
  })
}
