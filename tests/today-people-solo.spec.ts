/**
 * Today's lane 1 "Your people" for a student alone in the workspace (#30).
 *
 * With nobody else in the workspace, lane 1 used to fall through to the
 * all-clear: marked done, greyed out, and linked to an empty Messages. Now it
 * prompts an invite and links to People, whose Invite button must be on screen
 * without scrolling. A workspace with a second member keeps the all-clear.
 *
 * This checks the dashboard's wiring (members -> composeBrief), which the
 * pure-logic tests in brief.spec.ts cannot. Supabase is stubbed in the browser
 * with page.route (pattern from account-deletion-sweep.spec.ts); no backend.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PEOPLE_CLEAR, PEOPLE_SOLO } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const COUNSELOR_ID = '33333333-3333-4333-8333-333333333333'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW = '2026-12-11T00:00:00.000Z'

async function setup(page: Page, opts: { withCounselor: boolean }) {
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
  const counselorProfile = {
    id: COUNSELOR_ID, name: 'Dana Rivera', email: 'counselor@quadtest.dev', role_hint: 'counselor',
    onboarded: true, created_at: NOW,
  }
  const workspace = { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, title: null, created_at: NOW }
  const members = [
    { ...mine, profile },
    ...(opts.withCounselor
      ? [{
          workspace_id: WS, user_id: COUNSELOR_ID, role: 'advisor', perms: {}, title: 'Counselor',
          created_at: NOW, profile: counselorProfile,
        }]
      : []),
  ]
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

    // The seeded student is a confirmed 13+ account (#13).
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        // "My memberships" filters by user_id; "this workspace's members" does not.
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : members
      }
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

const peopleLane = (page: Page) =>
  page.locator('section.brief-item').filter({ hasText: 'Your people' })

for (const size of [{ width: 1360, height: 900 }, { width: 375, height: 812 }]) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size })

    test('a student alone sees an invite prompt that opens People with Invite on screen', async ({ page }) => {
      await setup(page, { withCounselor: false })
      await page.goto('/app')
      const lane = peopleLane(page)
      await expect(lane).toContainText(PEOPLE_SOLO.body)
      await expect(lane).not.toHaveClass(/is-done/)
      await expect(lane).not.toContainText(PEOPLE_CLEAR.body)

      await lane.getByRole('link', { name: PEOPLE_SOLO.action }).click()
      await expect(page).toHaveURL(/\/app\/people$/)
      await expect(page.getByRole('button', { name: 'Invite', exact: true })).toBeInViewport()
    })

    test('a workspace with a counselor in it keeps the all-clear', async ({ page }) => {
      await setup(page, { withCounselor: true })
      await page.goto('/app')
      const lane = peopleLane(page)
      await expect(lane).toContainText(PEOPLE_CLEAR.body)
      await expect(lane).toHaveClass(/is-done/)
      await expect(lane.getByRole('link', { name: PEOPLE_CLEAR.action })).toHaveAttribute('href', '/app/chat')
    })
  })
}
