/**
 * Work item #101: a student who had just written to their counselor in the
 * team chat read "never" (Today, Last seen) and "—" (Students, Last active),
 * and Today's brief said they "haven't started yet". And the other way round:
 * a counselor's own comment made a silent student read "today".
 *
 * Every reader of "when was the student last here" now uses the student-only
 * time: caseload_summary().student_last_active_at, raised to the student's own
 * latest chat message from student_last_chat_at() (which runs under the
 * caller's row-level security, see tests/db/student-last-chat.sql for who can
 * see which messages). Today and Students say the same words for it.
 *
 * Backend: stubbed (template: counselor-read-in-order.spec.ts). The stub
 * returns what the database returns for each case; the access rules are the
 * SQL test's job.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import {
  QUIET_DAYS,
  filterCaseload,
  sortCaseload,
  studentLastSeenAt,
  totalsFor,
  triageFor,
  withStudentChat,
  type CaseloadRow,
} from '../src/lib/caseload-signals'
import { composeCounselorBrief } from '../src/lib/brief'
import { COUNSELOR_QUIET } from '../src/lib/brief-copy'
import { LAST_SEEN_COPY } from '../src/lib/roster-copy'

const USER_ID = '00000000-0000-4000-8000-000000000101'
const EMAIL = 'last-seen@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
const BEN_WS = '00000000-0000-4000-8000-0000000001b1'
const CARA_WS = '00000000-0000-4000-8000-0000000001c1'
const BEN_ID = '00000000-0000-4000-8000-0000000001b2'
const CARA_ID = '00000000-0000-4000-8000-0000000001c2'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')
const user = {
  id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Quadtest Counselor' }, identities: [], created_at: NOW,
}
const profile = { id: USER_ID, name: 'Quadtest Counselor', email: EMAIL, role_hint: 'counselor', onboarded: true, created_at: NOW }
const member = (ws: string, owner: string, name: string) => ({
  workspace_id: ws, user_id: USER_ID, role: 'advisor', perms: {}, created_at: NOW, profile,
  workspace: { id: ws, name, owner_id: owner, grad_year: 2027, home_state: null, created_at: NOW },
})
const memberships = [member(BEN_WS, BEN_ID, 'Ben Quadtest'), member(CARA_WS, CARA_ID, 'Cara Quadtest')]

/** `from` defaults to the clock; pass the `now` a time is compared with when the exact day count matters. */
const daysAgo = (d: number, from = new Date()) => new Date(from.getTime() - d * 86_400_000).toISOString()

/** A student with a list and essays under way, so nothing but "last seen" is in play. */
const row = (ws: string, id: string, name: string, over: Partial<CaseloadRow> = {}): CaseloadRow => ({
  workspace_id: ws, workspace_name: name, grad_year: 2027, student_id: id,
  student_name: name, student_email: null, my_role: 'advisor',
  schools_total: 4, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 2, essays_not_started: 0, essays_drafting: 2, essays_in_review: 0,
  essays_final: 0, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
  tasks_assigned_to_me: 0, next_deadline: null, next_deadline_title: null,
  last_activity_at: null, net_price_total: null, student_last_active_at: null,
  ...over,
})

type ChatRow = { workspace_id: string; last_chat_at: string }
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function signIn(page: Page, caseload: CaseloadRow[], chat: ChatRow[]) {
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
    if (path === '/rest/v1/rpc/student_last_chat_at') return json(route, chat)
    if (path === '/rest/v1/rpc/review_queue') return json(route, [])
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? memberships[0] : memberships)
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
}

/** The text of the cell under `header` in the row that names `who`. */
async function cell(page: Page, who: string, header: RegExp) {
  await expect(page.locator('table tbody tr', { hasText: who }).first()).toBeVisible()
  return page.evaluate(
    ([who, src, flags]) => {
      const re = new RegExp(src, flags)
      for (const t of Array.from(document.querySelectorAll('table'))) {
        const heads = Array.from(t.querySelectorAll('thead th')).map((th) => (th.textContent ?? '').trim())
        const i = heads.findIndex((h) => re.test(h))
        if (i < 0) continue
        const tr = Array.from(t.querySelectorAll('tbody tr')).find((r) => (r.textContent ?? '').includes(who))
        if (tr) return (tr.querySelectorAll('td')[i]?.textContent ?? '').trim()
      }
      return null
    },
    [who, header.source, header.flags] as const,
  )
}

// Ben did nothing but post in the team chat a few minutes ago (no activity
// row, no essay edit). Cara is silent; her counselor commented today, which
// writes an `activity` row by an adult (last_activity_at = today).
const BEN = row(BEN_WS, BEN_ID, 'Ben Quadtest')
const CARA = row(CARA_WS, CARA_ID, 'Cara Quadtest', { last_activity_at: daysAgo(0) })
const CHAT: ChatRow[] = [{ workspace_id: BEN_WS, last_chat_at: daysAgo(0.002) }]

test.describe('screens', () => {
  test('Today: Ben who only chatted reads "today"; Cara whose counselor commented reads the no-activity word', async ({ page }) => {
    await signIn(page, [BEN, CARA], CHAT)
    await page.goto('/app')
    expect(await cell(page, 'Ben Quadtest', /^Last seen$/i)).toBe(LAST_SEEN_COPY.today)
    expect(await cell(page, 'Cara Quadtest', /^Last seen$/i)).toBe(LAST_SEEN_COPY.never)
    // The brief names Cara (never active) and not Ben.
    const body = (await page.locator('main').textContent()) ?? ''
    expect(body).toContain(COUNSELOR_QUIET.notStarted('Cara', 1))
    expect(body).not.toContain(COUNSELOR_QUIET.notStarted('Ben and Cara', 2))
  })

  test('Students: the same two, the same words', async ({ page }) => {
    await signIn(page, [BEN, CARA], CHAT)
    await page.goto('/app/students')
    expect(await cell(page, 'Ben Quadtest', /^Last active$/i)).toBe(LAST_SEEN_COPY.today)
    expect(await cell(page, 'Cara Quadtest', /^Last active$/i)).toBe(LAST_SEEN_COPY.never)
  })

  test('a DM the counselor is not in (the RPC returns no row) leaves Ben at "never" on both screens', async ({ page }) => {
    await signIn(page, [BEN, CARA], [])
    await page.goto('/app')
    expect(await cell(page, 'Ben Quadtest', /^Last seen$/i)).toBe(LAST_SEEN_COPY.never)
    await page.goto('/app/students')
    expect(await cell(page, 'Ben Quadtest', /^Last active$/i)).toBe(LAST_SEEN_COPY.never)
  })

  test('if student_last_chat_at fails, the roster still loads on the student-only time', async ({ page }) => {
    await signIn(page, [BEN, CARA], CHAT)
    // Registered after signIn's catch-all: Playwright tries the newest route first.
    await page.route('**/rest/v1/rpc/student_last_chat_at', (r) => json(r, { message: 'nope' }, 404))
    await page.goto('/app')
    expect(await cell(page, 'Ben Quadtest', /^Last seen$/i)).toBe(LAST_SEEN_COPY.never)
    expect(await cell(page, 'Cara Quadtest', /^Last seen$/i)).toBe(LAST_SEEN_COPY.never)
  })
})

test.describe('signals read the student-only time', () => {
  const now = new Date()
  // Adult commented today; the student was last here 20 days ago.
  const stale = row(CARA_WS, CARA_ID, 'Cara Quadtest', {
    last_activity_at: daysAgo(0, now),
    student_last_active_at: daysAgo(20, now),
  })
  // The student wrote today; no adult has done anything for a month.
  const fresh = row(BEN_WS, BEN_ID, 'Ben Quadtest', {
    last_activity_at: daysAgo(30, now),
    student_last_active_at: daysAgo(0, now),
  })

  test('withStudentChat raises the time to the later chat, only for its own workspace', () => {
    const [b, c] = withStudentChat([BEN, stale], [{ workspace_id: BEN_WS, last_chat_at: daysAgo(1, now) }])
    expect(Math.round((now.getTime() - Date.parse(b.student_last_active_at!)) / 86_400_000)).toBe(1)
    expect(c.student_last_active_at).toBe(stale.student_last_active_at)
    // An earlier chat never lowers a later own action.
    const [f] = withStudentChat([fresh], [{ workspace_id: BEN_WS, last_chat_at: daysAgo(9, now) }])
    expect(f.student_last_active_at).toBe(fresh.student_last_active_at)
  })

  test('triage, quiet totals and the quiet filter use the student time', () => {
    expect(triageFor(stale, now).reasons).toContain(`quiet 20d`)
    expect(triageFor(fresh, now).reasons.some((r) => r.startsWith('quiet'))).toBe(false)
    expect(totalsFor([stale, fresh]).quiet).toBe(1)
    expect(filterCaseload([stale, fresh], 'quiet').map((r) => r.student_name)).toEqual(['Cara Quadtest'])
    expect(QUIET_DAYS).toBeLessThan(20)
  })

  test('the Last seen sort uses the student time', () => {
    // Longest-quiet first: Cara (20d by her own time) before Ben (today).
    expect(sortCaseload([fresh, stale], 'activity').map((r) => r.student_name)).toEqual(['Cara Quadtest', 'Ben Quadtest'])
  })

  test('the brief: a silent student whose counselor commented is "not started"; one who only chatted is not', () => {
    const silent = row(CARA_WS, CARA_ID, 'Cara Quadtest', { last_activity_at: daysAgo(0, now) })
    const [chatted] = withStudentChat([BEN], CHAT)
    const brief = composeCounselorBrief({ counselorFirstName: "Quadtest", rows: [chatted, silent], queueLength: 0, firstInQueue: null, userId: USER_ID, now, lastFlourishOn: null })
    const text = JSON.stringify(brief)
    expect(text).toContain(COUNSELOR_QUIET.notStarted('Cara', 1))
    expect(text).not.toContain(COUNSELOR_QUIET.notStarted('Ben and Cara', 2))
  })

  test('a database without student_last_active_at falls back to last_activity_at', () => {
    const old = { ...stale } as Partial<CaseloadRow>
    delete old.student_last_active_at
    expect(studentLastSeenAt(old as CaseloadRow)).toBe(stale.last_activity_at)
    expect(studentLastSeenAt(stale)).toBe(stale.student_last_active_at)
  })
})
