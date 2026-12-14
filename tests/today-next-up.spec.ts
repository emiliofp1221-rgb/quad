/**
 * Today's lane 2 "Next up" for a student who has never dated anything (#39).
 *
 * It used to be marked done ("Nothing is dated") on day one. Now it is not
 * done and links to where a first date is set: the school list when there are
 * no schools, otherwise the first school with no deadline (its page holds the
 * round-date field). This checks the dashboard's wiring (list_schools ->
 * fetchDatedItems -> composeBrief -> rendered link), which the pure-logic tests
 * in brief.spec.ts cannot. Supabase is stubbed with page.route (setup copied
 * from today-people-solo.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { NEXT_UNDATED } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW = '2026-12-11T00:00:00.000Z'

const listSchool = (id: string, name: string, position: number, round_date: string | null) => ({
  id, workspace_id: WS, catalog_id: null, name, city: null, state: null, category: null, position,
  round: round_date ? 'rd' : null, round_date, app_status: 'researching', app_platform: null, notes: '',
  acceptance_rate: null, acceptance_rate_ed: null, acceptance_rate_rd: null, sat_low: null, sat_high: null,
  act_low: null, act_high: null, undergrad_population: null, cost: null, app_fee: null, fee_waived: false,
  net_price: null, added_by: USER_ID, created_at: NOW, updated_at: NOW,
})

async function setup(page: Page, schools: unknown[]) {
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'student@quadtest.dev',
    app_metadata: { provider: 'email' },
    user_metadata: {},
    created_at: NOW,
  }
  const profile = {
    id: USER_ID, name: 'Test Student', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW,
  }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: NOW }
  const session = {
    access_token: 'stub-access-token',
    refresh_token: 'stub-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24,
    user,
  }
  await page.addInitScript(
    ([key, value]) => {
      if (!sessionStorage.getItem('stub-seeded')) {
        localStorage.setItem(key, value)
        sessionStorage.setItem('stub-seeded', '1')
      }
    },
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )

  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })

  await page.route(`${SUPABASE_URL}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    const method = req.method()

    if (method === 'OPTIONS') return route.fulfill({ status: 204 })
    if (path.startsWith('/auth/v1/user')) return json(route, 200, user)
    if (path.startsWith('/auth/v1/')) return json(route, 200, {})

    // The stubbed student is a confirmed 13+ account (#13's age gate).
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      } else if (table === 'list_schools') rows = schools
      const accept = req.headers()['accept'] ?? ''
      if (accept.includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    return json(route, 404, {})
  })
}

const workLane = (page: Page) =>
  page.locator('section.brief-item').filter({ hasText: 'Next up' })
/* Lane 3 is the third brief item. ("The list" also matches lane 2's
   "Open the list", since hasText ignores case.) */
const shapeLane = (page: Page) => page.locator('section.brief-item').nth(2)

for (const size of [{ width: 1360, height: 900 }, { width: 375, height: 812 }]) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size })

    test('a brand-new student sees Next up not done, about dates, linking to the list', async ({ page }) => {
      await setup(page, [])
      await page.goto('/app')
      const lane = workLane(page)
      await expect(lane).toContainText(NEXT_UNDATED.bodyNoSchools)
      await expect(lane).not.toHaveClass(/is-done/)
      await expect(lane.getByRole('link', { name: NEXT_UNDATED.listAction }))
        .toHaveAttribute('href', NEXT_UNDATED.listTo)
      // Lane 3 asks for the first school; lane 2 does not repeat that button.
      await expect(shapeLane(page)).toBeVisible()
      await expect(lane.getByRole('link', { name: /school/i })).toHaveCount(0)
      await page.screenshot({ path: test.info().outputPath('today.png'), fullPage: true })
    })

    test('a student with undated schools is sent to the first one by list order', async ({ page }) => {
      await setup(page, [
        listSchool('bbbbbbbb-0000-4000-8000-000000000002', 'Second College', 2, null),
        listSchool('bbbbbbbb-0000-4000-8000-000000000001', 'First College', 1, null),
      ])
      await page.goto('/app')
      const lane = workLane(page)
      await expect(lane).toContainText(NEXT_UNDATED.bodySchools)
      await expect(lane).not.toHaveClass(/is-done/)
      await expect(lane.getByRole('link', { name: NEXT_UNDATED.setAction }))
        .toHaveAttribute('href', '/app/schools/bbbbbbbb-0000-4000-8000-000000000001')
    })
  })
}
