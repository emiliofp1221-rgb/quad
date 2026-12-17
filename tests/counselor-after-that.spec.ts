/**
 * Work item #79: counselor Today's "Next fourteen days" keeps its 0–14 day
 * list, and below it one "After that" line names the single nearest roster
 * next_deadline more than 14 days away — whether the list is empty or not.
 * Past-due and null deadlines never reach it, and nothing renders when no
 * deadline lies beyond 14 days.
 *
 * Two layers: the pure selector nextBeyondHorizon() with a fixed `now`, and
 * the rendered Today with a fixed browser clock and stubbed Supabase
 * (pattern: counselor-read-in-order.spec.ts). No database.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { HORIZON_DAYS, nextBeyondHorizon, studentChatPath, type CaseloadRow } from '../src/lib/caseload-signals'
import { HORIZON_AFTER } from '../src/lib/brief-copy'
import { fmtDayDate } from '../src/lib/utils'

const USER_ID = '00000000-0000-4000-8000-000000000079'
const OWNER_ID = '00000000-0000-4000-8000-00000000007a'
const WS = (n: number) => `00000000-0000-4000-8000-0000000007${n}0`
const EMAIL = 'after-that@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'
// Thursday 2026-12-17, mid-morning local time — the day of the user pass.
const TODAY = new Date(2026, 11, 17, 10, 0, 0)

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600 * 24 * 365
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
const membership = {
  workspace_id: WS(1), user_id: USER_ID, role: 'advisor', perms: {}, created_at: NOW, profile,
  workspace: { id: WS(1), name: 'Quadtest Ben', owner_id: OWNER_ID, grad_year: 2027, home_state: null, created_at: NOW },
}

const caseRow = (n: number, name: string, next: string | null, title: string | null): CaseloadRow => ({
  workspace_id: WS(n), workspace_name: `Quadtest ${name}`, grad_year: 2027, student_id: OWNER_ID,
  student_name: `Quadtest ${name}`, student_email: null, my_role: 'advisor',
  schools_total: 2, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
  essays_total: 1, essays_not_started: 0, essays_drafting: 1, essays_in_review: 0,
  essays_final: 0, drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0,
  tasks_assigned_to_me: 0, next_deadline: next, next_deadline_title: title,
  last_activity_at: NOW, net_price_total: null,
})

// Relative to 2026-12-17.
const BEN = caseRow(1, 'Ben', '2026-12-22', 'Quadtest Ben deadline') // 5 days
const ANA = caseRow(2, 'Ana', '2027-01-01', 'Quadtest Harvard RD') // 15 days, Fri Jan 1
const CARA = caseRow(3, 'Cara', '2027-01-16', 'Quadtest Cara deadline') // 30 days
const EDGE = caseRow(4, 'Edge', '2026-12-31', 'Quadtest edge deadline') // 14 days: in the list
const PAST = caseRow(5, 'Past', '2026-11-01', 'Quadtest past deadline') // past due
const NONE = caseRow(6, 'None', null, null)

/* ---------- The selector ---------- */

test.describe('nextBeyondHorizon()', () => {
  test('the 14-day window is the one the list uses', () => {
    expect(HORIZON_DAYS).toBe(14)
  })

  test('(a) every date beyond 14 days: the nearest one', () => {
    const got = nextBeyondHorizon([CARA, ANA], TODAY)
    expect(got?.row.workspace_id).toBe(ANA.workspace_id)
    expect(got?.d).toBe(15)
  })

  test('(b) list non-empty: still the nearest beyond 14, not a later one', () => {
    const got = nextBeyondHorizon([BEN, CARA, EDGE, ANA], TODAY)
    expect(got?.row.workspace_id).toBe(ANA.workspace_id)
    expect(got?.d).toBe(15)
  })

  test('(c) only past-due, null or ≤14 days: nothing', () => {
    expect(nextBeyondHorizon([PAST, NONE], TODAY)).toBeNull()
    expect(nextBeyondHorizon([BEN, EDGE, PAST, NONE], TODAY)).toBeNull()
    expect(nextBeyondHorizon([], TODAY)).toBeNull()
  })

  test('ties go to the first in rows order', () => {
    const twin = { ...ANA, workspace_id: WS(7), student_name: 'Quadtest Twin' }
    expect(nextBeyondHorizon([twin, ANA], TODAY)?.row.workspace_id).toBe(WS(7))
  })

  test('fmtDayDate names the weekday from the local date', () => {
    // 2027-01-01 is a Friday; 2026-12-17 a Thursday.
    const weekday = (s: string) => fmtDayDate(s).split(' ')[0]
    expect(weekday('2027-01-01')).toBe(weekday('2027-01-08'))
    expect(weekday('2027-01-01')).not.toBe(weekday('2026-12-31'))
    expect(fmtDayDate('2027-01-01').endsWith('Jan 1')).toBe(true)
    expect(fmtDayDate('2027-01-01').startsWith('Fri')).toBe(true)
  })
})

/* ---------- Counselor Today ---------- */

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function openToday(page: Page, caseload: CaseloadRow[]) {
  await page.clock.setFixedTime(TODAY)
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
    if (path === '/rest/v1/rpc/review_queue') return json(route, [])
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
  const section = page.locator('section').filter({ has: page.locator('.rule-head', { hasText: 'Next fourteen days' }) })
  await expect(section).toHaveCount(1)
  return section
}

const studentHref = (r: CaseloadRow) => `/app/students/${r.workspace_id}`
const leadFor = (r: CaseloadRow) => HORIZON_AFTER.lead(fmtDayDate(r.next_deadline!))

async function expectAfterThatNames(section: ReturnType<Page['locator']>, r: CaseloadRow, d: number) {
  const line = section.locator('a.row', { hasText: leadFor(r) })
  await expect(line).toHaveCount(1)
  await expect(line).toHaveAttribute('href', studentHref(r))
  await expect(line).toHaveClass(/\bhoverable\b/)
  const text = (await line.textContent()) ?? ''
  expect(text).toContain(r.next_deadline_title!)
  expect(text).toContain(r.student_name)
  expect(text).toContain(HORIZON_AFTER.days(d))
  expect(text).toContain(HORIZON_AFTER.daysSr(d).trim())
  return line
}

test.describe('counselor Today', () => {
  test('(a) list empty: the line names the nearest date beyond 14 days', async ({ page }) => {
    const section = await openToday(page, [CARA, ANA, PAST])
    await expect(section.locator('.brief-empty')).toHaveCount(1)
    await expectAfterThatNames(section, ANA, 15)
    // Only the one line: Cara (later) and the past-due date are nowhere.
    await expect(section.locator('a.row')).toHaveCount(1)
    await expect(section).not.toContainText(CARA.next_deadline_title!)
    await expect(section).not.toContainText(PAST.next_deadline_title!)
  })

  test('(b) list non-empty: the list is unchanged and the line still names the nearest', async ({ page }) => {
    const section = await openToday(page, [CARA, BEN, ANA, EDGE, PAST, NONE])
    // The list: Ben (5d) and Edge (14d), exactly as before; the line last.
    const rows = section.locator('a.row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toHaveAttribute('href', studentHref(BEN))
    await expect(rows.nth(1)).toHaveAttribute('href', studentHref(EDGE))
    await expect(rows.nth(0)).toContainText('5d')
    await expect(rows.nth(1)).toContainText('14d')
    const line = await expectAfterThatNames(section, ANA, 15)
    await expect(rows.nth(2)).toHaveAttribute('href', studentHref(ANA))
    await expect(section).not.toContainText(CARA.next_deadline_title!)
    await expect(section).not.toContainText(PAST.next_deadline_title!)

    // Same keyboard path as the rows: Tab from the last list row goes to that
    // row's Message link (#91), then lands on it; Enter opens the student.
    await rows.nth(1).focus()
    await page.keyboard.press('Tab')
    await expect(section.locator(`a[href="${studentChatPath(EDGE.workspace_id)}"]`)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(line).toBeFocused()
    await page.keyboard.press('Enter')
    await page.waitForURL((u) => u.pathname === studentHref(ANA))
  })

  test('(c) only past-due or no deadlines: no line, no wrapper', async ({ page }) => {
    const section = await openToday(page, [PAST, NONE])
    await expect(section.locator('.brief-empty')).toHaveCount(1)
    await expect(section.locator('a.row')).toHaveCount(0)
    await expect(section.locator('.rows')).toHaveCount(0)
    await expect(section).not.toContainText(PAST.next_deadline_title!)
  })

  test('(c) every date within 14 days: the list only, no line', async ({ page }) => {
    const section = await openToday(page, [BEN, EDGE, PAST])
    await expect(section.locator('a.row')).toHaveCount(2)
    await expect(section.locator('.rows')).toHaveCount(1)
  })
})
