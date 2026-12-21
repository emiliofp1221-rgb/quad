/**
 * #182: a planned test date shows on Planner and Calendar, and only there.
 *
 * The rules (planned only, today or later, same-day event wins, never done)
 * are pinned in node by deadlines.spec.ts. This checks the wiring the node
 * specs can't see: which pages ask for test_scores, and what the row offers.
 *
 *   - Planner (Schedule) and Calendar (agenda) show the row, linking to
 *     Profile, with the planned tag and no Edit or Remove control, even for an
 *     owner who can edit planning (done 1, 3, 4).
 *   - Today keeps the test out of everything but the Planner desk row, which
 *     counts what Planner shows (#188). Its brief, headline and Next up read
 *     the same with and without a planned test (#182 done 2).
 *   - Someone who can see planning but not profile: Planner never asks for
 *     test_scores (done 2, the includeProfile gate).
 *
 * Backend stubbed with page.route (signIn copied from dialog-initial-focus).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'
import { DESK_PLANNER, plannerDeskFact } from '../src/lib/brief-copy'
import { TEST_DATE_LABEL, TEST_KIND_LABELS } from '../src/lib/sat-copy'
import { toDateOnly } from '../src/lib/utils'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'planned-test@quadtest.dev'
const NOW = '2026-01-01T00:00:00.000Z'

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const ACCESS_TOKEN = [
  b64url({ alg: 'HS256', typ: 'JWT' }),
  b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp }),
  'sig',
].join('.')

const user = {
  id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL,
  app_metadata: { provider: 'email' }, user_metadata: { name: 'Maya Tester' }, identities: [], created_at: NOW,
}
const profile = { id: USER_ID, name: 'Maya Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }
const workspace = { id: WS_ID, name: 'Planned Test Workspace', owner_id: USER_ID, grad_year: 2028, home_state: null, created_at: NOW }
const owner = { workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile, workspace }
// Sees planning, not profile.
const noProfile = { ...owner, role: 'advisor', perms: { planning: 'view', profile: 'none' } }

const inDays = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return toDateOnly(d)
}

const plannedSat = {
  id: '00000000-0000-4000-8000-0000000000c1', workspace_id: WS_ID, kind: 'sat', subject: '',
  section1: 650, section2: 650, test_date: inDays(40), planned: true, position: 0, created_at: NOW, updated_at: NOW,
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Signs in; returns the list of test_scores request URLs the app made. */
async function signIn(page: Page, rows: Record<string, unknown[]> = {}, membership: object = owner) {
  const testScoreCalls: string[] = []
  await page.route('**/auth/v1/**', (route) => {
    const url = route.request().url()
    if (url.includes('/token'))
      return json(route, {
        access_token: ACCESS_TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: exp,
        refresh_token: 'refresh-token', user,
      })
    if (url.includes('/user')) return json(route, user)
    return json(route, {})
  })
  await page.route('**/rest/v1/**', (route) => {
    const url = route.request().url()
    const one = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (url.includes('/rest/v1/rpc/age_confirmed')) return json(route, true)
    if (url.includes('/rest/v1/profiles')) return json(route, one ? profile : [profile])
    if (url.includes('/rest/v1/workspace_members')) return json(route, one ? membership : [membership])
    const table = new URL(url).pathname.replace('/rest/v1/', '')
    if (table === 'test_scores') testScoreCalls.push(url)
    const list = rows[table]
    if (list && route.request().method() === 'GET') return json(route, one ? list[0] ?? {} : list)
    return json(route, one ? {} : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})
  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  return testScoreCalls
}

const satLink = (page: Page) =>
  page.locator('main').getByRole('link', { name: new RegExp(`^${TEST_KIND_LABELS.sat}\\b`) })

/** DatedRow: the row is the link; Edit/Remove would be its siblings. */
async function expectReadOnlyRow(page: Page, scope = page.locator('main')) {
  const link = scope.getByRole('link', { name: new RegExp(`^${TEST_KIND_LABELS.sat}\\b`) })
  await expect(link).toHaveCount(1)
  await expect(link).toHaveAttribute('href', '/app/profile')
  await expect(link).toContainText(TEST_DATE_LABEL.planned.toLowerCase())
  await expect(link).not.toHaveClass(/is-done/)
  const line = link.locator('xpath=..')
  await expect(line.getByRole('button')).toHaveCount(0)
  await expect(line.getByRole('checkbox')).toHaveCount(0)
}

test.use({ viewport: { width: 375, height: 800 } })

test('Planner shows a planned test as a read-only row linking to Profile', async ({ page }) => {
  const calls = await signIn(page, { test_scores: [plannedSat] })
  await page.goto('/app/planner')
  await expectReadOnlyRow(page)
  expect(calls.length).toBeGreaterThan(0)
  // Only the date and what the test is: never the scores.
  for (const u of calls) expect(decodeURIComponent(u)).not.toContain('section')
})

test('Calendar shows the planned test on its day, read-only in the day sheet', async ({ page }) => {
  await signIn(page, { test_scores: [plannedSat] })
  await page.goto(PLANNER_LINKS.month)
  // The test is 40 days out, so it may sit in next month's grid.
  const cell = page.getByRole('button', { name: new RegExp(`— ${TEST_KIND_LABELS.sat}$`) })
  const jump = page.getByRole('button', { name: 'Jump there' })
  await expect(cell.or(jump).first()).toBeVisible()
  if (await jump.count()) await jump.click()
  await expect(cell).toHaveCount(1)
  await cell.click()
  await expectReadOnlyRow(page, page.getByRole('dialog'))
})

/** Today's main text, and the Planner desk row's fact on its own. */
async function readToday(page: Page, rows: Record<string, unknown[]>, membership: object = owner) {
  const calls = await signIn(page, rows, membership)
  await page.goto('/app')
  const row = page.locator('.brief-index a[href="/app/planner"] .fact')
  await expect(row).toHaveCount(1)
  await page.waitForLoadState('networkidle')
  const fact = (await row.textContent()) ?? ''
  // Everything else on Today, with only the Planner row's fact taken out.
  const rest = await page.locator('main').evaluate((m) => {
    const c = m.cloneNode(true) as HTMLElement
    c.querySelector('.brief-index a[href="/app/planner"] .fact')?.remove()
    return c.textContent
  })
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
  return { calls, fact, rest }
}

// #188 done 1, 4: the Planner row counts the test Planner shows; nothing else
// on Today (headline, Next up, late count, brief) changes (#182 C2).
test('Today: the Planner desk row counts a planned test, and nothing else on Today changes', async ({ page }) => {
  const without = await readToday(page, {})
  const withTest = await readToday(page, { test_scores: [plannedSat] })
  expect(without.fact).toBe(DESK_PLANNER.none)
  expect(withTest.fact).toBe(DESK_PLANNER.open(1))
  expect(withTest.rest).toBe(without.rest)
  // Asked, but only for the date and what the test is: never the scores.
  expect(withTest.calls.length).toBeGreaterThan(0)
  for (const u of withTest.calls) expect(decodeURIComponent(u)).not.toContain('section')
})

// #188 done 6: a planned test whose day has passed is not counted (Planner drops it).
test('Today: a past planned test is not counted on the Planner desk row', async ({ page }) => {
  const past = await readToday(page, { test_scores: [{ ...plannedSat, test_date: inDays(-3) }] })
  expect(past.fact).toBe(DESK_PLANNER.none)
})

// #188 done 2: a same-day "Test date" event naming the test stands in for it,
// so the row counts one thing, as Planner shows one row.
test('Today: a test with a same-day event naming it counts once', async ({ page }) => {
  const ev = {
    id: '00000000-0000-4000-8000-0000000000e1', workspace_id: WS_ID, title: 'SAT at Lincoln High',
    date: plannedSat.test_date, kind: 'test', list_school_id: null, created_at: NOW,
  }
  const both = await readToday(page, { test_scores: [plannedSat], events: [ev] })
  expect(both.fact).toBe(DESK_PLANNER.open(1))
})

// #188 done 3: without profile view, no test_scores request and the same row.
test('Today: without profile view, no test_scores request and the Planner row is unchanged', async ({ page }) => {
  // Only an owner gets the student desk; perms on the membership override the role.
  const ownerNoProfile = { ...owner, perms: { profile: 'none' } }
  const hidden = await readToday(page, { test_scores: [plannedSat] }, ownerNoProfile)
  expect(hidden.calls).toEqual([])
  expect(hidden.fact).toBe(DESK_PLANNER.none)
})

// #188 done 5: the pure rule.
test.describe('#188 pure: plannerDeskFact', () => {
  const t = { id: 'test-1' }
  test('only a planned test reads one thing with a date', () => {
    expect(plannerDeskFact(0, 0, [], [t])).toBe(DESK_PLANNER.open(1))
  })
  test('a test plus a done-only list reads one thing, not nothing left', () => {
    expect(plannerDeskFact(0, 0, [{ done: true }], [t])).toBe(DESK_PLANNER.open(1))
  })
  test('open items plus tests add up', () => {
    expect(plannerDeskFact(0, 0, [{ done: false }, { done: false }, { done: true }], [t, t])).toBe(DESK_PLANNER.open(4))
  })
  test('no tests: none, noneLeft and open as before', () => {
    expect(plannerDeskFact(0, 0, [], [])).toBe(DESK_PLANNER.none)
    expect(plannerDeskFact(0, 0, [{ done: true }], [])).toBe(DESK_PLANNER.noneLeft)
    expect(plannerDeskFact(0, 0, [{ done: false }, { done: true }], [])).toBe(DESK_PLANNER.open(1))
  })
  test('tracked requirements keep their line, tests or not', () => {
    const line = plannerDeskFact(3, 1, [], [])
    expect(line).toMatch(/\b1\b.*\b3\b/)
    expect(plannerDeskFact(3, 1, [{ done: false }], [t, t])).toBe(line)
  })
})

test('without profile view, Planner never asks for test_scores', async ({ page }) => {
  const calls = await signIn(page, { test_scores: [plannedSat] }, noProfile)
  await page.goto('/app/planner')
  await page.waitForLoadState('networkidle')
  expect(calls).toEqual([])
  await expect(satLink(page)).toHaveCount(0)
})
