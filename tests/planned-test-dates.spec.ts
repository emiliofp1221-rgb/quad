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
 *   - Today never asks for test_scores, and its brief reads the same with and
 *     without a planned test (done 2).
 *   - Someone who can see planning but not profile: Planner never asks for
 *     test_scores (done 2, the includeProfile gate).
 *
 * Backend stubbed with page.route (signIn copied from dialog-initial-focus).
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'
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

test('Today never asks for test_scores, and reads the same with or without one', async ({ page }) => {
  const read = async (rows: Record<string, unknown[]>) => {
    const calls = await signIn(page, rows)
    await page.goto('/app')
    await expect(page.locator('main')).toContainText(/\S/)
    await page.waitForLoadState('networkidle')
    const text = await page.locator('main').innerText()
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.context().clearCookies()
    await page.evaluate(() => localStorage.clear())
    return { calls, text }
  }
  const without = await read({})
  const withTest = await read({ test_scores: [plannedSat] })
  expect(withTest.calls).toEqual([])
  expect(withTest.text).toBe(without.text)
})

test('without profile view, Planner never asks for test_scores', async ({ page }) => {
  const calls = await signIn(page, { test_scores: [plannedSat] }, noProfile)
  await page.goto('/app/planner')
  await page.waitForLoadState('networkidle')
  expect(calls).toEqual([])
  await expect(satLink(page)).toHaveCount(0)
})
