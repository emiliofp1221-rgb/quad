/**
 * Aid & costs: with no parent in the workspace, the toast after "Add FAFSA &
 * CSS tasks" names the place the tasks are: Planner, To-dos (#198). It used to
 * say "the board", which means Notes.
 *
 * Backend: stubbed (pattern: aid-uc-fees-row.spec.ts); task inserts are recorded.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { AID_TASKS_ADDED } from '../src/app/aid-copy'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const WS_ID = '00000000-0000-4000-8000-0000000000aa'
const EMAIL = 'aid-tasks-toast@quadtest.dev'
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
  user_metadata: { name: 'Aid Tester' },
  identities: [],
  created_at: NOW,
}
const profile = { id: USER_ID, name: 'Aid Tester', email: EMAIL, role_hint: 'student', onboarded: true, created_at: NOW }

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Opens Aid & costs as the student, the only member. Returns the task rows the page inserts. */
async function openAid(page: Page) {
  const tasks: Array<{ assigned_to: string | null }> = []
  const workspace = { id: WS_ID, name: 'Aid Test Workspace', owner_id: USER_ID, grad_year: 2027, home_state: 'MA', created_at: NOW }
  const membership = { workspace_id: WS_ID, user_id: USER_ID, role: 'owner', perms: {}, created_at: NOW, profile, workspace }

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
    if (path.endsWith('/profiles')) return json(route, one ? profile : [profile])
    if (path.endsWith('/workspace_members')) return json(route, one ? membership : [membership])
    if (path.endsWith('/tasks') && req.method() === 'POST') {
      tasks.push(...req.postDataJSON())
      return route.fulfill({ status: 201, body: '' })
    }
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': '*/0' }, body: '' })
    return json(route, one ? null : [])
  })
  await page.route('**/storage/v1/**', (route) => json(route, []))
  await page.routeWebSocket(/realtime/, () => {})

  await page.goto('/login')
  await page.getByPlaceholder('you@example.com').fill(EMAIL)
  await page.getByLabel('Password', { exact: true }).fill('quadtest123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL(/\/app/)
  await page.goto('/app/aid')
  return tasks
}

test('pure: the aid toast names Planner, To-dos, never a Tasks page or the board', () => {
  expect(AID_TASKS_ADDED).toContain('Planner')
  expect(AID_TASKS_ADDED).toContain('To-dos')
  expect(AID_TASKS_ADDED).not.toMatch(/\bTasks\b|\bboard\b/)
})

test('adding aid tasks with no parent shows the toast that names Planner, To-dos', async ({ page }) => {
  const tasks = await openAid(page)
  await page.getByRole('button', { name: 'Add FAFSA & CSS tasks', exact: true }).click()
  await expect(page.locator('.toast-text')).toHaveText(AID_TASKS_ADDED)
  // The unassigned path really ran.
  expect(tasks.length).toBeGreaterThan(0)
  for (const t of tasks) expect(t.assigned_to).toBeNull()
})
