/**
 * Work item #145: the counselor's Today, with no student urgent and one student
 * 13 days from a deadline with nothing started (Jamal in the pitch), plus one
 * student with no schools (Sam).
 *
 * Rendered against a stubbed caseload (page.route, pattern from
 * roster-next-deadline.spec.ts; no backend):
 *   - the deck and the roster lane show the #145 constants, never "Take the win";
 *   - done 6 (guard): the lane's "Open the roster" lands on /app/students with
 *     no query, no filter chip but "All" pressed, and the sort on 'risk'
 *     ("Needs attention"), which puts Jamal first. It must not land on the
 *     'attention' chip, which would show nobody.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { COUNSELOR_DECK, COUNSELOR_ROSTER } from '../src/lib/brief-copy'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUPABASE_URL = loadEnv('development', root, 'VITE_').VITE_SUPABASE_URL
const STORAGE_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`
const USER_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date(Date.now() - 86_400_000).toISOString()

const isoDaysFromToday = (d: number) => {
  const t = new Date()
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

const STUDENTS = [
  // Alphabetically first and on track, so 'risk' and 'name' sorts disagree about him.
  { name: 'Abe Calm', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', schools: 4, essays: 2, final: 2, next: null as string | null },
  { name: 'Sam Nolist', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', schools: 0, essays: 0, final: 0, next: null as string | null },
  { name: 'Jamal Soon', ws: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', schools: 3, essays: 0, final: 0, next: isoDaysFromToday(13) },
]

async function setup(page: Page) {
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'someone@quadtest.dev',
    app_metadata: { provider: 'email' }, user_metadata: {}, created_at: NOW,
  }
  const profile = { id: USER_ID, name: 'Dana Rivera', email: user.email, role_hint: 'counselor', onboarded: true, created_at: NOW }
  const ws0 = STUDENTS[0].ws
  const workspace = { id: ws0, name: 'Abe', owner_id: '22222222-2222-4222-8222-222222222222', grad_year: 2027, home_state: null, created_at: NOW }
  const mine = { workspace_id: ws0, user_id: USER_ID, role: 'advisor', perms: {}, title: null, created_at: NOW }
  const caseload = STUDENTS.map((s, k) => ({
    workspace_id: s.ws, workspace_name: s.name.split(' ')[0], grad_year: 2027,
    student_id: `22222222-2222-4222-8222-00000000000${k}`, student_name: s.name, student_email: null,
    my_role: 'advisor', schools_total: s.schools, schools_submitted: 0, reqs_total: 0, reqs_done: 0, reqs_overdue: 0,
    overdue_total: 0, overdue_oldest: null, overdue_title: null,
    essays_total: s.essays, essays_not_started: 0, essays_drafting: s.essays - s.final, essays_in_review: 0, essays_final: s.final,
    drafts_awaiting: 0, open_comments: 0, my_pending_requests: 0, tasks_assigned_to_me: 0,
    next_deadline: s.next, next_deadline_title: s.next ? 'Northeastern University' : null,
    next_deadline_kind: s.next ? 'round' : null,
    last_activity_at: NOW, net_price_total: null,
  }))
  const session = {
    access_token: 'stub-access-token', refresh_token: 'stub-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24, user,
  }
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [STORAGE_KEY, JSON.stringify(session)] as const,
  )
  await page.routeWebSocket(/realtime/, () => {})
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
    if (path === '/rest/v1/rpc/caseload_summary') return json(route, 200, caseload)
    if (path === '/rest/v1/rpc/age_confirmed') return json(route, 200, true)
    if (path.startsWith('/rest/v1/rpc/')) return json(route, 200, [])
    if (path.startsWith('/rest/v1/')) {
      if (method !== 'GET' && method !== 'HEAD') return json(route, 200, [])
      const table = path.slice('/rest/v1/'.length)
      let rows: unknown[] = []
      if (table === 'profiles') rows = [profile]
      else if (table === 'workspace_members') {
        rows = url.searchParams.has('user_id') ? [{ ...mine, workspace }] : [{ ...mine, profile }]
      }
      if ((req.headers()['accept'] ?? '').includes('vnd.pgrst.object')) {
        if (rows.length === 0) return json(route, 406, { code: 'PGRST116', message: 'no rows', details: null, hint: null })
        return json(route, 200, rows[0])
      }
      return json(route, 200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` })
    }
    if (path.startsWith('/storage/')) return json(route, 200, [])
    return json(route, 404, {})
  })
}

test('#145 Today names the deadline-soon student, and "Open the roster" lands sorted by need with no chip', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await setup(page)
  await page.goto('/app')

  await expect(page.locator('.brief-deck')).toHaveText(COUNSELOR_DECK.deadlineSoon(1))
  await expect(page.locator('.brief-deck')).not.toContainText('Take the win')

  const lane = page.locator('section.clane', { has: page.locator('.eyebrow', { hasText: 'The roster' }) })
  await expect(lane).toHaveCount(1)
  await expect(lane).toContainText(`${COUNSELOR_ROSTER.clear} ${COUNSELOR_ROSTER.soon(1)} ${COUNSELOR_ROSTER.noList(1)}`)

  await lane.getByRole('link', { name: 'Open the roster' }).click()
  await expect(page).toHaveURL(/\/app\/students$/)
  expect(new URL(page.url()).search).toBe('')

  const chips = page.getByRole('group', { name: 'Filter students' }).getByRole('button')
  await expect(chips).toHaveCount(5)
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true') // "All"
  for (let k = 1; k < 5; k++) await expect(chips.nth(k)).toHaveAttribute('aria-pressed', 'false')

  const sort = page.getByRole('combobox', { name: 'Sort students' })
  await expect(sort).toHaveValue('risk')
  // The sort's label is the same words as the 'attention' chip (the clash #145 left open).
  const chipLabel = (await chips.nth(1).textContent())!.trim()
  expect(await sort.evaluate((s: HTMLSelectElement) => s.selectedOptions[0].textContent)).toBe(chipLabel)

  // 'risk' ranks both 'watch' students (Jamal, Sam) above the on-track one,
  // though his name sorts first. Between the two 'watch' rows the order is the
  // sort's own business (out of scope for #145).
  const rows = page.locator('table tbody tr')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(2)).toContainText('Abe Calm')
  await expect(rows.nth(0).or(rows.nth(1)).filter({ hasText: 'Jamal Soon' })).toHaveCount(1)
})
