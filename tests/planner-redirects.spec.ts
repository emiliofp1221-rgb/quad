/**
 * #27: the retired /app/tasks and /app/calendar routes redirect into the
 * Planner, and the Today brief's late to-do opens the Planner's To-dos view,
 * with "Planner" highlighted in the nav, at desktop and phone widths.
 *
 * Supabase is stubbed in the browser (pattern from account-deletion-sweep):
 * a signed-in student with one workspace and one late to-do with no school.
 * No backend is needed.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { PLANNER_LINKS } from '../src/lib/deadlines-shape'
import { LATE_ACTION } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The app's own Supabase URL, loaded the same way Vite loads it for the app.
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

const USER_ID = '11111111-1111-4111-8111-111111111111'
const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW = '2026-12-11T00:00:00.000Z'
const LATE_TASK = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', workspace_id: WS, title: 'Ask for a recommendation letter',
  notes: '', status: 'todo', assigned_to: null, due_date: '2026-01-05', list_school_id: null,
  position: 0, created_by: USER_ID, created_at: NOW, updated_at: NOW,
}

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'student@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Test Student', email: user.email, role_hint: 'student', onboarded: true, created_at: NOW }
  const membership = {
    workspace_id: WS, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW,
    workspace: { id: WS, name: 'My applications', owner_id: USER_ID, grad_year: 2027, home_state: null, created_at: NOW },
  }
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(([key, value]) => {
    if (!sessionStorage.getItem('stub-seeded')) {
      localStorage.setItem(key, value)
      sessionStorage.setItem('stub-seeded', '1')
    }
  }, [STORAGE_KEY, JSON.stringify(session)] as const)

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
    // An email account confirmed 13+ at sign-up (#13).
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [membership] : [{ ...membership, profile }]
      } else if (table === 'tasks') rows = [LATE_TASK]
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

const nav = (page: Page) => page.getByRole('navigation', { name: 'Sections' })

async function expectPlannerView(page: Page, view: 'todos' | 'month', label: string) {
  await expect(page).toHaveURL((u) => u.pathname === '/app/planner' && u.searchParams.get('view') === view)
  await expect(nav(page).getByRole('link', { name: 'Planner' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
}

for (const width of [1360, 375]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('the Today brief\'s late to-do opens Planner > To-dos', async ({ page }) => {
      await setup(page)
      await page.goto('/app')
      const button = page.getByRole('link', { name: LATE_ACTION.todos })
      await expect(button).toBeVisible({ timeout: 15000 })
      await expect(button).toHaveAttribute('href', PLANNER_LINKS.todos)
      await button.click()
      await expectPlannerView(page, 'todos', 'To-dos')
    })

    test('/app/tasks redirects to Planner > To-dos and Back does not return to it', async ({ page }) => {
      await setup(page)
      await page.goto('/app')
      await expect(nav(page)).toBeVisible({ timeout: 15000 })
      await page.goto('/app/tasks')
      await expectPlannerView(page, 'todos', 'To-dos')
      await page.goBack()
      await expect(page).toHaveURL((u) => u.pathname === '/app')
    })

    test('/app/calendar redirects to Planner > Month, which has a way to add a date', async ({ page }) => {
      await setup(page)
      await page.goto('/app/calendar')
      await expectPlannerView(page, 'month', 'Month')
      await expect(page.getByRole('button', { name: /^Add/ }).first()).toBeVisible()
    })
  })
}
